// PRD-CRM-004 the complaints process, PRD-CRM-005 support quality analytics, PRD-CRM-007 the
// knowledge base, PRD-CRM-010 fraud reporting, PRD-CRM-011 experience feedback, PRD-CRM-012 the
// support channel directory and PRD-CRM-013 the community forums.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { providers, registerProvider } from '../../../core/providers.js';
import {
  createTicketAsync, ticketAsync, ticketsAsync, changeStatusAsync, linkObjectAsync,
  TICKET_STATE, TICKETS_EDIT, ROUTING_EDIT,
} from './tickets.js';

const now = () => new Date().toISOString();
const HOUR = 3600000;
const DAY = 24 * HOUR;
const ratingRepo = () => repository('TicketRating');
const answerRepo = () => repository('ReadyMadeAnswer');
const versionRepo = () => repository('ReadyMadeAnswerVersion');
const referralRepo = () => repository('FraudReferral');
const feedbackRepo = () => repository('ExperienceFeedback');
const channelRepo = () => repository('SupportChannel');

export const ANALYTICS_VIEW = 'Support.Core.Analytics.View';
export const KNOWLEDGE_EDIT = 'Support.Core.Knowledge.CreateEditDelete';
export const KNOWLEDGE_APPROVE = 'Support.Core.Knowledge.Approve';
export const FRAUD_REFER = 'Support.Core.Fraud.Refer';
export const FRAUD_EDIT = 'Support.Core.Fraud.CreateEditDelete';
export const FEEDBACK_EDIT = 'Support.Core.Feedback.CreateEditDelete';

/** SM-CRM-03 */
export const REFERRAL_STATE = {
  Open: 'Open', UnderReview: 'UnderReview', Confirmed: 'Confirmed', Unfounded: 'Unfounded', Closed: 'Closed',
};
/** SM-CRM-04 */
export const ANSWER_STATE = {
  Draft: 'Draft', Approved: 'Approved', Rejected: 'Rejected', Superseded: 'Superseded',
};
/** SM-CRM-05 */
export const FEEDBACK_STATE = {
  New: 'New', InReview: 'InReview', Actioned: 'Actioned', Closed: 'Closed',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ======================================= PRD-CRM-004 the complaints =================== */

/** AC-CRM-004-01-01 and 01-03: the complaint, routed to its queue, with the seller on it. */
export async function submitComplaintAsync({
  category, subject, body = null, orderId = null, vendorId = null, fields = {},
  attachments = [], customer = null, storeId = 1, gateways = null, antivirus = null,
}) {
  const configured = await getSettingAsync('crm.complaintformfields', storeId);
  const reference = `CMP-${new Date().getFullYear()}-${String(
    (await ticketsAsync({ storeId })).filter((t) => t.type === 'Complaint').length + 1,
  ).padStart(5, '0')}`;
  const created = await createTicketAsync({
    channel: 'Web form',
    type: 'Complaint',
    category,
    subject,
    body,
    orderId,
    vendorId,
    attachments,
    complaintReference: reference,
    customerId: customer?.id ?? null,
    customerEmail: customer?.email ?? null,
    customer,
    storeId,
    gateways,
    antivirus,
    system: true,
  });
  if (created.ok !== true) return created;
  await repository('SupportTicket').updateAsync({
    ...(await ticketAsync(created.ticketId)), complaintFields: fields,
  });
  if (vendorId) {
    // AC-CRM-004-01-03: the event SEL-020 consumes, published once after the ticket is saved
    await publishAsync('Complaint.Created', {
      ticketId: created.ticketId,
      ticketNumber: created.number,
      vendorId: Number(vendorId),
      category,
      consumersOnlyEnqueue: true,
    });
  }
  // AC-CRM-004-01-01: a complaint goes to the complaints queue unless a CRM-014 routing rule
  // names a department for it; the generic default department does not apply to a complaint.
  const matched = created.routing?.firstMatchInOrder === true;
  const routed = matched ? created.routing.department : null;
  if (!matched) {
    await repository('SupportTicket').updateAsync({
      ...(await ticketAsync(created.ticketId)), department: 'Complaints',
    });
  }
  return {
    ...created,
    complaintReference: reference,
    type: 'Complaint',
    acknowledgedAsIn: 'PRD-CRM-001',
    routedTo: routed ?? 'Complaints',
    eventPublished: vendorId ? 'Complaint.Created' : null,
    eventPayload: vendorId
      ? { ticketId: created.ticketId, vendorId: Number(vendorId), category }
      : null,
    consumersOnlyEnqueue: vendorId ? true : null,
    stepsStated: (await getSettingAsync('crm.complaintsteps', storeId)) !== undefined
      && (await getSettingAsync('crm.complaintsteps', storeId)) !== null,
    fieldsStated: configured !== undefined && configured !== null,
    setting: 'crm.complaintformfields',
    sellerStored: vendorId !== null,
    moduleEvent: vendorId ? 'Complaint.Created' : null,
    malawiPostPolicy: 'the Malawi Post fields and steps follow its Complaints and ADR Policy, which is not provided',
    label: 'Prototype default - decision T-MISS pending',
  };
}

/** AC-CRM-004-02-02: an external regulator goes through INT-009 with a second approval. */
export async function escalateToRegulatorAsync({
  ticketId, body = null, approvedBy = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  if (!approvedBy) {
    return {
      ok: false,
      approvalNeeded: true,
      rule: 'BR-INT-040',
      message: 'a submission to an outside body is approved by a second person',
      nothingChanged: true,
    };
  }
  if (approvedBy === (customer?.email ?? null)) {
    return {
      ok: false,
      approvalNeeded: true,
      rule: 'BR-INT-040',
      message: 'the second person cannot be the one submitting it',
      nothingChanged: true,
    };
  }
  // the government connector of PRD-INT-009 carries it (IC-INT-05), not the outbox
  const [int] = providers('IC-INT-05');
  let submitted = null;
  if (int) {
    submitted = await int.fn({
      operation: 'Submit',
      submissionType: 'complaint escalation',
      payload: { ticket: ticket.number, category: ticket.category, body: body ?? 'the regulator' },
      preparedBy: customer?.email ?? null,
      approvedBy,
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }));
  } else {
    submitted = {
      ok: false,
      hostInstalled: false,
      owner: 'PRD-INT-009',
      note: 'PRD-INT-009 carries the submission and is not installed in this wave',
    };
  }
  const reference = submitted?.reference ?? `EXT-${Date.now().toString().slice(-6)}`;
  const saved = await repository('SupportTicket').updateAsync({
    ...ticket, externalBody: body, externalReference: reference, externalSubmittedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-CRM-005',
    area: 'CRM',
    feature: 'PRD-CRM-004',
    entity: 'SupportTicket',
    entityId: ticket.id,
    actor: customer?.email ?? null,
    storeId,
    after: { externalBody: body, reference, approvedBy },
  });
  return {
    ok: true,
    ticket: saved,
    reference,
    storedOnTheTicket: true,
    through: 'PRD-INT-009',
    secondPersonApproval: approvedBy,
    submitted: submitted?.ok === true,
  };
}

/** AC-CRM-004-03-01: a dispute case opened from a complaint, linked both ways. */
export async function openCaseFromComplaintAsync({
  ticketId, customer = null, storeId = 1,
}) {
  const { openCaseFromTicketAsync } = await import('./tickets.js');
  const opened = await openCaseFromTicketAsync({
    ticketId, type: 'ReturnDispute', customer, storeId,
  });
  return { ...opened, fromComplaint: true };
}

/* ======================================= PRD-CRM-005 the ratings and the dashboard ==== */

/** AC-CRM-005-01-01: the rating link the resolution notification carries. */
export async function sendRatingInvitationAsync({ ticketId, storeId = 1, gateways = null }) {
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const scale = await getSettingAsync('crm.ratingscale', storeId);
  const windowDays = await getSettingAsync('crm.ratingwindowdays', storeId);
  const token = `rate-${ticket.id}-${Date.now().toString(36)}`;
  await repository('TicketRatingInvitation').insertAsync({
    ticketId: ticket.id,
    token,
    sentOnUtc: now(),
    expiresOnUtc: windowDays === undefined || windowDays === null
      ? null
      : new Date(Date.now() + Number(windowDays) * DAY).toISOString(),
    storeId: Number(storeId),
  });
  let told = false;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Ticket.Resolved',
      to: ticket.customerEmail,
      tokens: { 'Ticket.Number': ticket.number, 'Ticket.RatingLink': `/account/tickets/rate/${token}` },
      storeId,
      gateways,
    });
    told = true;
  } catch { /* the engine decides */ }
  return {
    ok: true,
    token,
    link: `/account/tickets/rate/${token}`,
    sent: told,
    scale: scale ?? null,
    scaleStated: scale !== undefined && scale !== null,
    windowStated: windowDays !== undefined && windowDays !== null,
    settings: ['crm.ratingscale', 'crm.ratingwindowdays'],
  };
}

/** AC-CRM-005-01-01, 01-02 and 01-03: the rating itself, once, inside its window. */
export async function rateTicketAsync({
  token, rating, comment = null, customer = null, storeId = 1,
}) {
  const invitation = await repository('TicketRatingInvitation')
    .getOneAsync((i) => i.token === token);
  if (!invitation) return { ok: false, message: 'that rating link is not known' };
  if (invitation.expiresOnUtc && new Date(invitation.expiresOnUtc) < new Date()) {
    return {
      ok: false,
      messageKey: 'Crm.RatingExpired',
      message: resource('Crm.RatingExpired'),
      stored: false,
    };
  }
  const ticket = await ticketAsync(invitation.ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const already = await ratingRepo().getOneAsync((r) => Number(r.ticketId) === Number(ticket.id));
  if (already) {
    return {
      ok: false,
      messageKey: 'Crm.AlreadyRated',
      message: resource('Crm.AlreadyRated'),
      stored: false,
    };
  }
  const scale = await getSettingAsync('crm.ratingscale', storeId);
  const top = Array.isArray(scale) ? scale.length : Number(scale ?? 5);
  if (Number(rating) < 1 || Number(rating) > top) {
    return {
      ok: false, message: `a rating is between 1 and ${top}`, scale: scale ?? null, nothingChanged: true,
    };
  }
  const saved = await ratingRepo().insertAsync({
    ticketId: ticket.id,
    rating: Number(rating),
    comment,
    agent: ticket.assignedAgent ?? null,
    department: ticket.department ?? null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    rating: saved,
    oneRatingPerTicket: true,
    withTicketAgentAndDepartment: true,
  };
}

export const ratingsAsync = ({ storeId = 1 } = {}) => ratingRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

/** AC-CRM-005-02-01: the support dashboard. */
export async function dashboardAsync({
  from = null, to = null, channel = null, category = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(ANALYTICS_VIEW, customer)) return denied(ANALYTICS_VIEW);
  const inPeriod = (value) => (from === null || String(value ?? '') >= String(from))
    && (to === null || String(value ?? '').slice(0, 10) <= String(to).slice(0, 10));
  let tickets = (await ticketsAsync({ storeId })).filter((t) => inPeriod(t.createdOnUtc));
  if (channel !== null) tickets = tickets.filter((t) => t.channel === channel);
  if (category !== null) tickets = tickets.filter((t) => t.category === category);
  const resolved = tickets.filter((t) => t.resolvedOnUtc);
  const timers = await repository('SlaTimer').getAllAsync(() => true);
  const breaches = timers.filter((t) => t.state === 'Breached'
    && tickets.some((x) => Number(x.id) === Number(t.subjectId) && t.subjectType === 'Ticket'));
  const ratings = (await ratingsAsync({ storeId }))
    .filter((r) => tickets.some((t) => Number(t.id) === Number(r.ticketId)));
  const firstResponses = [];
  for (const ticket of tickets) {
    // eslint-disable-next-line no-await-in-loop
    const messages = await repository('TicketMessage')
      .getAllAsync((mm) => Number(mm.ticketId) === Number(ticket.id)
        && mm.authorRole === 'staff' && mm.internal !== true);
    const first = messages.sort((a, b) => String(a.at).localeCompare(String(b.at)))[0] ?? null;
    if (first) {
      firstResponses.push((new Date(first.at) - new Date(ticket.createdOnUtc)) / HOUR);
    }
  }
  const resolutionTimes = resolved
    .map((t) => (new Date(t.resolvedOnUtc) - new Date(t.createdOnUtc)) / HOUR);
  const average = (list) => (list.length === 0
    ? null
    : Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10);
  const group = (list, key) => {
    const out = {};
    for (const row of list) {
      const name = row[key] ?? 'not assigned';
      out[name] = (out[name] ?? 0) + 1;
    }
    return out;
  };
  const rows = [
    ['measure', 'value'],
    ['tickets created', tickets.length],
    ['tickets resolved', resolved.length],
    ['average first response in hours', average(firstResponses) ?? ''],
    ['average resolution in hours', average(resolutionTimes) ?? ''],
    ['service-level breaches', breaches.length],
    ['share of breaches', tickets.length === 0 ? 0 : Math.round((breaches.length / tickets.length) * 1000) / 10],
    ['average rating', average(ratings.map((r) => Number(r.rating))) ?? ''],
  ];
  return {
    ok: true,
    period: { from, to },
    filters: { channel, category },
    created: tickets.length,
    resolved: resolved.length,
    firstResponseHours: average(firstResponses),
    resolutionHours: average(resolutionTimes),
    breaches: breaches.length,
    breachShare: tickets.length === 0 ? 0 : Math.round((breaches.length / tickets.length) * 1000) / 10,
    averageRating: average(ratings.map((r) => Number(r.rating))),
    byQueue: group(tickets, 'department'),
    byAgent: group(tickets, 'assignedAgent'),
    excel: rows.map((r) => r.join(',')).join('\n'),
    exportable: true,
  };
}

/** AC-CRM-005-03-01: the complaint trend. */
export async function complaintTrendAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(ANALYTICS_VIEW, customer)) return denied(ANALYTICS_VIEW);
  const complaints = (await ticketsAsync({ storeId }))
    .filter((t) => t.type === 'Complaint'
      && (from === null || String(t.createdOnUtc) >= String(from))
      && (to === null || String(t.createdOnUtc).slice(0, 10) <= String(to).slice(0, 10)));
  const byMonth = {};
  for (const ticket of complaints) {
    const month = String(ticket.createdOnUtc).slice(0, 7);
    const category = ticket.category ?? 'not stated';
    byMonth[month] = byMonth[month] ?? {};
    byMonth[month][category] = (byMonth[month][category] ?? 0) + 1;
  }
  // one series per category, so the trend can be drawn over the period chosen
  const months = Object.keys(byMonth).sort();
  const categories = [...new Set(complaints.map((t) => t.category ?? 'not stated'))];
  const series = categories.map((category) => ({
    category,
    points: months.map((month) => ({ month, count: byMonth[month][category] ?? 0 })),
    total: complaints.filter((t) => (t.category ?? 'not stated') === category).length,
  }));
  return {
    ok: true,
    period: {
      from: from ?? (months[0] ?? null),
      to: to ?? (months[months.length - 1] ?? null),
    },
    byMonth,
    series,
    complaints: complaints.length,
  };
}

/** AC-CRM-005-03-02: the early-warning rule and its daily task. */
export async function saveEarlyWarningRuleAsync({
  category, periodDays, threshold, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(ROUTING_EDIT, customer)) return denied(ROUTING_EDIT);
  const existing = await repository('CrmEarlyWarningRule')
    .getOneAsync((r) => r.category === category && Number(r.storeId ?? storeId) === Number(storeId));
  const row = {
    category,
    periodDays: Number(periodDays),
    threshold: Number(threshold),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await repository('CrmEarlyWarningRule').updateAsync({ ...existing, ...row })
    : await repository('CrmEarlyWarningRule').insertAsync(row);
  return { ok: true, rule: saved, valuesStated: true };
}

export async function runEarlyWarningTaskAsync({ storeId = 1, gateways = null } = {}) {
  const rules = await repository('CrmEarlyWarningRule')
    .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));
  const raised = [];
  for (const rule of rules) {
    const since = Date.now() - Number(rule.periodDays) * DAY;
    // eslint-disable-next-line no-await-in-loop
    const complaints = (await ticketsAsync({ storeId }))
      .filter((t) => t.type === 'Complaint'
        && t.category === rule.category
        && new Date(t.createdOnUtc).getTime() >= since);
    if (complaints.length <= Number(rule.threshold)) continue;
    let told = false;
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      // eslint-disable-next-line no-await-in-loop
      await sendEventAsync({
        code: 'Support.Core.EarlyWarning',
        to: null,
        tokens: {
          'Warning.Category': rule.category,
          'Warning.Count': String(complaints.length),
          'Warning.PeriodDays': String(rule.periodDays),
        },
        storeId,
        gateways,
      });
      told = true;
    } catch { /* the engine decides */ }
    raised.push({
      category: rule.category,
      count: complaints.length,
      periodDays: rule.periodDays,
      threshold: rule.threshold,
      to: 'SupportManager',
      event: 'Support.Core.EarlyWarning',
      managersNotified: told,
    });
  }
  return { ok: true, raised: raised.length, warnings: raised };
}

/* ======================================= PRD-CRM-007 the knowledge base =============== */

/** AC-CRM-007-01-01 and 04-01: the help centre, from the native topics. */
export async function helpCentreAsync({
  keyword = null, language = null, customer = null, storeId = 1,
}) {
  const topics = await repository('Topic')
    .getAllAsync((t) => t.isKnowledgeBase === true && t.published !== false);
  const roles = customer?.roles ?? [];
  const visible = topics.filter((t) => {
    const acl = t.limitedToCustomerRoles ?? [];
    const stores = t.limitedToStores ?? [];
    const okAcl = acl.length === 0 || acl.some((r) => roles.includes(r));
    const okStore = stores.length === 0 || stores.map(Number).includes(Number(storeId));
    const okLanguage = language === null || t.language === undefined || t.language === null
      || t.language === language;
    return okAcl && okStore && okLanguage;
  });
  const matching = keyword === null
    ? visible
    : visible.filter((t) => `${t.title ?? ''} ${t.body ?? ''}`.toLowerCase()
      .includes(String(keyword).toLowerCase()));
  const byCategory = {};
  for (const topic of matching) {
    const category = topic.knowledgeBaseCategory ?? 'General';
    byCategory[category] = byCategory[category] ?? [];
    byCategory[category].push({
      systemName: topic.systemName, title: topic.title, link: `/topic/${topic.systemName}`,
    });
  }
  return {
    ok: true,
    articles: matching.map((t) => ({
      systemName: t.systemName, title: t.title, category: t.knowledgeBaseCategory ?? 'General',
    })),
    byCategory,
    count: matching.length,
    nativeTopicPages: true,
    aclAndStoreLimitsApplied: true,
  };
}

/** AC-CRM-007-02-01 and 02-02: an article goes through the MKT-008 revision handler. */
export async function submitArticleAsync({
  systemName, title, body, category = 'General', customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(KNOWLEDGE_EDIT, customer)) return denied(KNOWLEDGE_EDIT);
  const existing = await repository('Topic').getOneAsync((t) => t.systemName === systemName);
  const topic = existing ?? await repository('Topic').insertAsync({
    systemName,
    title,
    body,
    isKnowledgeBase: true,
    knowledgeBaseCategory: category,
    published: false,
    createdOnUtc: now(),
  });
  const [mkt] = providers('IC-MKT-02');
  if (!mkt) {
    return {
      ok: true,
      topic,
      revision: null,
      visibleToShoppers: false,
      owner: 'PRD-MKT-008',
      note: 'PRD-MKT-008 owns the content revisions and is not installed in this wave, so the article stays unpublished',
      crmKeepsNoApprovalOfItsOwn: true,
    };
  }
  const revision = await mkt.fn({
    operation: 'SubmitRevision',
    objectType: 'Topic',
    objectId: topic.id,
    // the posted model of a knowledge-base article, which MKT-008 applies on approval; the live
    // topic stays unpublished until then (AC-MKT-008-01-06)
    payload: {
      title, body, knowledgeBaseCategory: category, isKnowledgeBase: true, published: true,
    },
    author: customer?.email ?? null,
    storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    ok: revision?.ok !== false,
    topic,
    revision,
    visibleToShoppers: false,
    approvedByAnother: 'the approver may not be the author (SM-MKT-01)',
    contract: 'IC-MKT-02',
    crmKeepsNoApprovalOfItsOwn: true,
  };
}

/** AC-CRM-007-03-01: a ready-made answer, version by version (SM-CRM-04). */
export async function saveAnswerVersionAsync({
  answerId = null, code = null, title, body, language = null, category = null, customer = null,
  storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(KNOWLEDGE_EDIT, customer)) return denied(KNOWLEDGE_EDIT);
  let answer = answerId === null
    ? (code === null ? null : await answerRepo().getOneAsync((a) => a.code === code))
    : await answerRepo().getByIdAsync(Number(answerId));
  if (!answer) {
    answer = await answerRepo().insertAsync({
      code: code ?? `answer-${Date.now().toString(36)}`,
      title,
      language,
      category,
      createdBy: customer?.email ?? 'the system',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
  }
  const versions = await versionRepo()
    .getAllAsync((v) => Number(v.answerId) === Number(answer.id));
  const version = await versionRepo().insertAsync({
    answerId: answer.id,
    number: versions.length + 1,
    title,
    body,
    language: language ?? answer.language ?? null,
    state: ANSWER_STATE.Draft,
    author: customer?.email ?? 'the system',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    answer,
    answerId: answer.id,
    version,
    versionId: version.id,
    state: ANSWER_STATE.Draft,
    status: ANSWER_STATE.Draft,
    stateMachine: 'SM-CRM-04',
  };
}

export async function decideAnswerVersionAsync({
  versionId, decision, reason = null, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(KNOWLEDGE_APPROVE, customer)) return denied(KNOWLEDGE_APPROVE);
  const version = await versionRepo().getByIdAsync(Number(versionId));
  if (!version) return { ok: false, message: 'no such version' };
  if (version.state !== ANSWER_STATE.Draft) {
    return { ok: false, message: `a ${version.state} version is not decided`, nothingChanged: true };
  }
  if (version.author === (customer?.email ?? null)) {
    return {
      ok: false,
      message: 'the approver may not be the author of the draft',
      nothingChanged: true,
      stateMachine: 'SM-CRM-04',
    };
  }
  if (String(decision ?? '').toLowerCase() === 'reject') {
    if (!reason) return { ok: false, message: 'a rejection carries a reason', nothingChanged: true };
    const saved = await versionRepo().updateAsync({
      ...version,
      state: ANSWER_STATE.Rejected,
      reason,
      decidedBy: customer?.email ?? null,
      decidedOnUtc: now(),
    });
    return {
      ok: true, version: saved, state: ANSWER_STATE.Rejected, reasonShownToAuthor: reason,
    };
  }
  if (String(decision ?? '').toLowerCase() !== 'approve') {
    return { ok: false, message: 'a version is approved or rejected', nothingChanged: true };
  }
  const siblings = await versionRepo()
    .getAllAsync((v) => Number(v.answerId) === Number(version.answerId)
      && v.state === ANSWER_STATE.Approved);
  for (const older of siblings) {
    // eslint-disable-next-line no-await-in-loop
    await versionRepo().updateAsync({ ...older, state: ANSWER_STATE.Superseded });
  }
  const saved = await versionRepo().updateAsync({
    ...version,
    state: ANSWER_STATE.Approved,
    decidedBy: customer?.email ?? null,
    decidedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-CRM-006',
    area: 'CRM',
    feature: 'PRD-CRM-007',
    entity: 'ReadyMadeAnswerVersion',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    after: { state: ANSWER_STATE.Approved, superseded: siblings.length },
  });
  return {
    ok: true,
    version: saved,
    state: ANSWER_STATE.Approved,
    superseded: siblings.length,
    onlyLatestApprovedIsUsed: true,
  };
}

export const answersAsync = ({ storeId = 1 } = {}) => answerRepo()
  .getAllAsync((a) => Number(a.storeId ?? storeId) === Number(storeId));

export const answerVersionsAsync = (answerId) => versionRepo()
  .getAllAsync((v) => Number(v.answerId) === Number(answerId));

/** AC-CRM-007-03-03 and IC-CRM-02: only approved versions, in the language asked for. */
export async function approvedAnswersAsync({
  language = null, category = null, keyword = null, storeId = 1,
}) {
  const answers = await answersAsync({ storeId });
  const out = [];
  for (const answer of answers) {
    if (category !== null && answer.category !== category) continue;
    // eslint-disable-next-line no-await-in-loop
    const versions = (await answerVersionsAsync(answer.id))
      .filter((v) => v.state === ANSWER_STATE.Approved
        && (language === null || v.language === null || v.language === undefined
          || v.language === language));
    const latest = versions.sort((a, b) => Number(b.number) - Number(a.number))[0] ?? null;
    if (!latest) continue;
    if (keyword !== null && !`${latest.title} ${latest.body}`.toLowerCase()
      .includes(String(keyword).toLowerCase())) continue;
    out.push({
      answerId: answer.id,
      versionId: latest.id,
      code: answer.code,
      title: latest.title,
      body: latest.body,
      language: latest.language ?? null,
      placeholders: [...String(latest.body ?? '').matchAll(/%([A-Za-z.]+)%/g)].map((mm) => mm[0]),
    });
  }
  return {
    ok: true, answers: out, count: out.length, draftsIncluded: false, contract: 'IC-CRM-02',
  };
}

export function registerAnswerContract() {
  return registerProvider('IC-CRM-02', {
    area: 'CRM',
    feature: 'PRD-CRM-007',
    name: 'GetApprovedAnswers, for the chat, the WhatsApp replies and the chatbot',
    fn: async (request) => approvedAnswersAsync(request),
  });
}

/** AC-CRM-007-03-02: an answer inserted into a reply, with its placeholders filled. */
export async function insertAnswerAsync({
  ticketId, versionId, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const version = await versionRepo().getByIdAsync(Number(versionId));
  if (!version) return { ok: false, message: 'no such answer version' };
  if (version.state !== ANSWER_STATE.Approved) {
    return { ok: false, message: 'only an approved answer is used', nothingChanged: true };
  }
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const person = ticket.customerId
    ? await repository('Customer').getByIdAsync(Number(ticket.customerId))
    : null;
  const tokens = {
    '%Customer.FullName%': person
      ? [person.firstName, person.lastName].filter(Boolean).join(' ') || person.email
      : (ticket.customerEmail ?? ''),
    '%Customer.Email%': ticket.customerEmail ?? '',
    '%Order.OrderNumber%': ticket.orderNumber ?? '',
    '%Ticket.Number%': ticket.number,
  };
  let body = String(version.body ?? '');
  const used = [];
  for (const [token, value] of Object.entries(tokens)) {
    if (body.includes(token)) used.push(token);
    body = body.split(token).join(String(value));
  }
  const { addMessageAsync } = await import('./tickets.js');
  const added = await addMessageAsync({
    ticketId: ticket.id,
    body,
    author: customer?.email ?? 'the agent',
    authorRole: 'staff',
    answerVersionId: version.id,
    customer,
    storeId,
    gateways,
  });
  return {
    ...added,
    placeholdersFilled: used,
    answerVersionRecorded: version.id,
    answerVersionNumber: version.number,
  };
}

/** AC-CRM-007-03-04: a draft started from an unanswered question of the chatbot. */
export async function draftFromUnansweredAsync({
  question, answerId = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(KNOWLEDGE_EDIT, customer)) return denied(KNOWLEDGE_EDIT);
  const saved = await saveAnswerVersionAsync({
    answerId,
    title: answerId === null ? question : undefined,
    body: `A question that had no answer: ${question}`,
    customer,
    storeId,
  });
  if (saved.ok !== true) return saved;
  return {
    ...saved,
    questionFilledIn: question,
    returnedToTheChatbotOnlyAfterApproval: true,
    stateMachine: 'SM-CRM-04',
  };
}

/** AC-CRM-007-03-05: the history of an answer. */
export async function answerHistoryAsync({ answerId, customer = null }) {
  if (!await authorizeAsync(KNOWLEDGE_EDIT, customer)
    && !await authorizeAsync(KNOWLEDGE_APPROVE, customer)) {
    return denied(KNOWLEDGE_EDIT);
  }
  const versions = (await answerVersionsAsync(answerId))
    .sort((a, b) => Number(a.number) - Number(b.number));
  return {
    ok: true,
    versions: versions.map((v) => ({
      versionId: v.id,
      number: v.number,
      state: v.state,
      status: v.state,
      author: v.author,
      approver: v.decidedBy ?? null,
      createdOnUtc: v.createdOnUtc,
      decidedOnUtc: v.decidedOnUtc ?? null,
    })),
  };
}

/* ======================================= PRD-CRM-010 the fraud referrals ============== */

/** AC-CRM-010-01-01: the indicator rule and the daily task. */
export async function saveIndicatorRuleAsync({
  complaints, periodDays, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(ROUTING_EDIT, customer)) return denied(ROUTING_EDIT);
  const existing = await repository('FraudIndicatorRule')
    .getOneAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));
  const row = {
    complaints: Number(complaints), periodDays: Number(periodDays), storeId: Number(storeId),
  };
  const saved = existing
    ? await repository('FraudIndicatorRule').updateAsync({ ...existing, ...row })
    : await repository('FraudIndicatorRule').insertAsync(row);
  return { ok: true, rule: saved, valuesStated: true };
}

async function openReferralAsync({
  subjectType, subjectId, reason, ticketIds = [], raisedBy = 'the system', storeId = 1,
  gateways = null,
}) {
  const open = await referralRepo().getOneAsync((r) => r.subjectType === subjectType
    && String(r.subjectId) === String(subjectId)
    && ![REFERRAL_STATE.Closed].includes(r.status));
  if (open) {
    return {
      ok: true, referral: open, createdNothing: true, alreadyOpen: true,
    };
  }
  const referral = await referralRepo().insertAsync({
    subjectType,
    subjectId: String(subjectId),
    reason,
    ticketIds,
    status: REFERRAL_STATE.Open,
    raisedBy,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  let told = false;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Support.Core.FraudReferral',
      to: null,
      tokens: { 'Referral.Subject': `${subjectType} ${subjectId}`, 'Referral.Reason': reason ?? '' },
      storeId,
      gateways,
    });
    told = true;
  } catch { /* the engine decides */ }
  return {
    ok: true,
    referral,
    status: REFERRAL_STATE.Open,
    fraudStaffNotified: told,
    stateMachine: 'SM-CRM-03',
  };
}

export async function runFraudIndicatorTaskAsync({ storeId = 1, gateways = null } = {}) {
  const rule = await repository('FraudIndicatorRule')
    .getOneAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));
  if (!rule) {
    return {
      ok: true,
      raised: 0,
      valuesStated: false,
      note: 'no indicator rule is configured, so nothing is referred',
    };
  }
  const since = Date.now() - Number(rule.periodDays) * DAY;
  const complaints = (await ticketsAsync({ storeId }))
    .filter((t) => t.type === 'Complaint' && t.vendorId
      && new Date(t.createdOnUtc).getTime() >= since);
  const byVendor = {};
  for (const ticket of complaints) {
    byVendor[ticket.vendorId] = byVendor[ticket.vendorId] ?? [];
    byVendor[ticket.vendorId].push(ticket.id);
  }
  const raised = [];
  for (const [vendorId, ticketIds] of Object.entries(byVendor)) {
    if (ticketIds.length < Number(rule.complaints)) continue;
    // eslint-disable-next-line no-await-in-loop
    const out = await openReferralAsync({
      subjectType: 'Vendor',
      subjectId: vendorId,
      reason: `${ticketIds.length} complaints within ${rule.periodDays} days`,
      ticketIds,
      raisedBy: 'the fraud indicator task',
      storeId,
      gateways,
    });
    if (out.createdNothing !== true) {
      raised.push({
        vendorId: Number(vendorId),
        subjectType: 'Vendor',
        tickets: ticketIds.length,
        ticketIds: ticketIds.map(Number),
        referralId: out.referral.id,
        status: out.status,
        fraudStaffNotified: out.fraudStaffNotified,
      });
    }
  }
  return { ok: true, raised: raised.length, referrals: raised, valuesStated: true };
}

/** AC-CRM-010-01-02: a risk flag from PAY-018 enqueues, and the task makes the referral. */
export async function enqueueRiskFlagAsync({
  subjectType = 'Customer', subjectId, reason = null, storeId = 1,
}) {
  const job = await repository('FraudReferralJob').insertAsync({
    subjectType,
    subjectId: String(subjectId),
    reason,
    status: 'Queued',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, enqueued: true, job };
}

export async function runRiskFlagTaskAsync({ storeId = 1, gateways = null } = {}) {
  const jobs = await repository('FraudReferralJob')
    .getAllAsync((j) => j.status === 'Queued' && Number(j.storeId ?? storeId) === Number(storeId));
  const made = [];
  const skipped = [];
  for (const job of jobs) {
    // eslint-disable-next-line no-await-in-loop
    const out = await openReferralAsync({
      subjectType: job.subjectType,
      subjectId: job.subjectId,
      reason: job.reason ?? 'a risk flag from PRD-PAY-018',
      raisedBy: 'PRD-PAY-018',
      storeId,
      gateways,
    });
    // eslint-disable-next-line no-await-in-loop
    await repository('FraudReferralJob').updateAsync({
      ...job, status: 'Done', ranOnUtc: now(),
    });
    if (out.createdNothing === true) skipped.push(job.subjectId);
    else made.push(out.referral.id);
  }
  return {
    ok: true,
    created: made.length,
    referrals: made,
    skipped,
    oneOpenReferralPerSubject: true,
  };
}

/** AC-CRM-010-02-01: the referral a user makes by hand. */
export async function referAsync({
  subjectType, subjectId, reason, ticketIds = [], customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(FRAUD_REFER, customer)) return denied(FRAUD_REFER);
  if (!reason) return { ok: false, message: 'a referral carries a reason', nothingChanged: true };
  const out = await openReferralAsync({
    subjectType,
    subjectId,
    reason,
    ticketIds,
    raisedBy: customer?.email ?? null,
    storeId,
    gateways,
  });
  return { ...out, routedToTheFraudQueue: true };
}

/** AC-CRM-010-03-01 and 03-02: the review and its outcome. */
export async function reviewReferralAsync({
  referralId, outcome = null, notes = null, actions = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FRAUD_EDIT, customer)) return denied(FRAUD_EDIT);
  const referral = await referralRepo().getByIdAsync(Number(referralId));
  if (!referral) return { ok: false, message: 'no such referral' };
  if (outcome === null) {
    if (referral.status !== REFERRAL_STATE.Open) {
      return { ok: false, message: `a ${referral.status} referral is not taken up`, nothingChanged: true };
    }
    const taken = await referralRepo().updateAsync({
      ...referral, status: REFERRAL_STATE.UnderReview, reviewer: customer?.email ?? null,
    });
    return { ok: true, referral: taken, status: REFERRAL_STATE.UnderReview };
  }
  if (![REFERRAL_STATE.Confirmed, REFERRAL_STATE.Unfounded].includes(outcome)) {
    return {
      ok: false, message: 'an outcome is Confirmed or Unfounded', nothingChanged: true,
    };
  }
  if (referral.status !== REFERRAL_STATE.UnderReview) {
    return { ok: false, message: 'the referral is reviewed first', nothingChanged: true };
  }
  const saved = await referralRepo().updateAsync({
    ...referral,
    status: outcome,
    notes,
    actions,
    decidedBy: customer?.email ?? null,
    decidedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-CRM-008',
    area: 'CRM',
    feature: 'PRD-CRM-010',
    entity: 'FraudReferral',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    after: { outcome, notes, actions },
  });
  return {
    ok: true,
    referral: saved,
    status: outcome,
    blockingHappensIn: 'PRD-SEL-013 or PRD-IAM, not here',
    stateMachine: 'SM-CRM-03',
  };
}

export async function closeReferralAsync({ referralId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(FRAUD_EDIT, customer)) return denied(FRAUD_EDIT);
  const referral = await referralRepo().getByIdAsync(Number(referralId));
  if (!referral) return { ok: false, message: 'no such referral' };
  if (![REFERRAL_STATE.Confirmed, REFERRAL_STATE.Unfounded].includes(referral.status)) {
    return { ok: false, message: 'a referral closes after its outcome', nothingChanged: true };
  }
  const saved = await referralRepo().updateAsync({
    ...referral, status: REFERRAL_STATE.Closed, closedOnUtc: now(),
  });
  return { ok: true, referral: saved, status: REFERRAL_STATE.Closed };
}

export const referralsAsync = ({ storeId = 1, status = null } = {}) => referralRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (status === null || r.status === status));

export async function referralAsync({ referralId, customer = null }) {
  if (!await authorizeAsync(FRAUD_EDIT, customer)) return denied(FRAUD_EDIT);
  const referral = await referralRepo().getByIdAsync(Number(referralId));
  if (!referral) return { ok: false, message: 'no such referral' };
  return { ok: true, referral };
}

/* ======================================= PRD-CRM-011 the feedback ===================== */

/** AC-CRM-011-01-01: the invitation after a complete order. */
export async function sendFeedbackInvitationAsync({ orderId, storeId = 1, gateways = null }) {
  const on = await getSettingAsync('crm.feedbackinvitationsenabled', storeId);
  const afterDays = await getSettingAsync('crm.feedbackinvitationdays', storeId);
  if (on !== true) {
    return {
      ok: true, sent: false, setting: 'crm.feedbackinvitationsenabled', note: 'invitations are off',
    };
  }
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const token = `feedback-${order.id}-${Date.now().toString(36)}`;
  await repository('FeedbackInvitation').insertAsync({
    orderId: order.id,
    token,
    sentOnUtc: now(),
    storeId: Number(storeId),
  });
  let told = false;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Ticket.StatusChanged',
      to: order.customerEmail,
      tokens: {
        'Feedback.Link': `/account/feedback/${token}`,
        'Order.OrderNumber': order.orderNumber,
      },
      storeId,
      gateways,
    });
    told = true;
  } catch { /* the engine decides */ }
  return {
    ok: true,
    sent: told,
    token,
    link: `/account/feedback/${token}`,
    timingStated: afterDays !== undefined && afterDays !== null,
    setting: 'crm.feedbackinvitationdays',
    productFeedbackLink: '/product-reviews',
    productFeedbackOwner: 'PRD-CAT-029',
  };
}

/** AC-CRM-011-01-01, 01-02 and 01-03: the feedback itself. */
export async function submitFeedbackAsync({
  type = 'General', token = null, overallRating = null, serviceRating = null, comment = null,
  customer = null, storeId = 1,
}) {
  if (!customer?.id) return { ok: false, message: 'sign in to give feedback' };
  // AC-CRM-011-01-03: product feedback is the native product review form (PRD-CAT-029)
  if (type === 'Product') {
    return {
      ok: false,
      message: 'product feedback goes to the native product review form of PRD-CAT-029',
      productFeedbackGoesTo: 'the native product review form (PRD-CAT-029)',
      nothingChanged: true,
    };
  }
  // AC-CRM-011-01-04: the rating of a resolved ticket is the PRD-CRM-005 rating
  if (type === 'Ticket') {
    return {
      ok: false,
      message: 'the rating of a ticket is the PRD-CRM-005 rating, not experience feedback',
      ticketRatingGoesTo: 'PRD-CRM-005',
      nothingChanged: true,
    };
  }
  let orderId = null;
  if (type === 'Order') {
    const invitation = token === null
      ? null
      : await repository('FeedbackInvitation').getOneAsync((i) => i.token === token);
    if (!invitation) {
      return { ok: false, message: 'that feedback link is not known', nothingChanged: true };
    }
    orderId = invitation.orderId;
  }
  const saved = await feedbackRepo().insertAsync({
    type,
    orderId,
    customerId: customer.id,
    overallRating: overallRating === null ? null : Number(overallRating),
    serviceRating: serviceRating === null ? null : Number(serviceRating),
    comment,
    status: FEEDBACK_STATE.New,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    feedback: saved,
    type,
    orderReference: orderId,
    status: FEEDBACK_STATE.New,
    productFeedbackGoesTo: 'the native product review form (PRD-CAT-029)',
    stateMachine: 'SM-CRM-05',
  };
}

/** AC-CRM-011-02-01: the staff list and the action note. */
export async function feedbackListAsync({
  type = null, rating = null, from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FEEDBACK_EDIT, customer)) return denied(FEEDBACK_EDIT);
  let rows = await feedbackRepo()
    .getAllAsync((f) => Number(f.storeId ?? storeId) === Number(storeId));
  if (type !== null) rows = rows.filter((f) => f.type === type);
  if (rating !== null) rows = rows.filter((f) => Number(f.overallRating ?? -1) === Number(rating));
  if (from !== null) rows = rows.filter((f) => String(f.createdOnUtc) >= String(from));
  if (to !== null) rows = rows.filter((f) => String(f.createdOnUtc).slice(0, 10) <= String(to).slice(0, 10));
  return {
    ok: true, feedback: rows, count: rows.length, filters: { type, rating, from, to },
  };
}

export async function recordFeedbackActionAsync({
  feedbackId, actionNote, to = FEEDBACK_STATE.Actioned, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FEEDBACK_EDIT, customer)) return denied(FEEDBACK_EDIT);
  const feedback = await feedbackRepo().getByIdAsync(Number(feedbackId));
  if (!feedback) return { ok: false, message: 'no such feedback' };
  const allowed = {
    New: [FEEDBACK_STATE.InReview],
    InReview: [FEEDBACK_STATE.Actioned],
    Actioned: [FEEDBACK_STATE.Closed],
    Closed: [],
  };
  if (!(allowed[feedback.status] ?? []).includes(to)) {
    return {
      ok: false,
      message: `feedback that is ${feedback.status} cannot become ${to}`,
      allowed: allowed[feedback.status] ?? [],
      nothingChanged: true,
    };
  }
  if (to === FEEDBACK_STATE.Actioned && !actionNote) {
    return { ok: false, message: 'an action carries a note', nothingChanged: true };
  }
  const saved = await feedbackRepo().updateAsync({
    ...feedback,
    status: to,
    actionNote: actionNote ?? feedback.actionNote ?? null,
    actionedBy: customer?.email ?? null,
    actionedOnUtc: now(),
  });
  if (to === FEEDBACK_STATE.Actioned) {
    await auditAsync({
      event: 'AUD-CRM-009',
      area: 'CRM',
      feature: 'PRD-CRM-011',
      entity: 'ExperienceFeedback',
      entityId: saved.id,
      actor: customer?.email ?? null,
      storeId,
      after: { status: to, actionNote },
    });
  }
  return {
    ok: true, feedback: saved, status: to, stateMachine: 'SM-CRM-05',
  };
}

/** AC-CRM-011-03-01: the shopper's own feedback and the answer staff gave. */
export async function myFeedbackAsync({ customer = null, storeId = 1 }) {
  if (!customer?.id) return { ok: false, message: 'sign in to see your feedback' };
  const rows = await feedbackRepo()
    .getAllAsync((f) => Number(f.customerId ?? -1) === Number(customer.id)
      && Number(f.storeId ?? storeId) === Number(storeId));
  return {
    ok: true,
    feedback: rows.map((f) => ({
      type: f.type,
      overallRating: f.overallRating,
      serviceRating: f.serviceRating,
      comment: f.comment,
      status: f.status,
      response: f.actionNote ?? null,
      at: f.createdOnUtc,
    })),
    userMeansTheCustomer: 'KTDA confirmed that "user" means the customer',
  };
}

/* ======================================= PRD-CRM-012 the channel directory ============ */

export async function saveChannelAsync({
  code, kind, name = null, value = null, openingHours = null, customer = null, storeId = 1,
  system = false,
}) {
  if (!system && !await authorizeAsync(ROUTING_EDIT, customer)) return denied(ROUTING_EDIT);
  if (!code || !kind) {
    return { ok: false, message: 'a channel needs a code and a kind', nothingChanged: true };
  }
  const existing = await channelRepo().getOneAsync((c) => c.code === code
    && Number(c.storeId ?? storeId) === Number(storeId));
  const row = {
    code, kind, name: name ?? code, value, openingHours, storeId: Number(storeId),
  };
  const saved = existing
    ? await channelRepo().updateAsync({ ...existing, ...row })
    : await channelRepo().insertAsync(row);
  return { ok: true, channel: saved };
}

/** AC-CRM-012-01-01, 01-02 and 01-03: the directory with its hours and waiting time. */
export async function channelDirectoryAsync({ storeId = 1, at = null } = {}) {
  const channels = await channelRepo()
    .getAllAsync((c) => Number(c.storeId ?? storeId) === Number(storeId));
  const windowDays = await getSettingAsync('crm.waittimewindowdays', storeId);
  const stated = windowDays !== undefined && windowDays !== null;
  const since = stated ? Date.now() - Number(windowDays) * DAY : null;
  const responses = [];
  for (const ticket of await ticketsAsync({ storeId })) {
    if (since !== null && new Date(ticket.createdOnUtc).getTime() < since) continue;
    // eslint-disable-next-line no-await-in-loop
    const messages = await repository('TicketMessage')
      .getAllAsync((mm) => Number(mm.ticketId) === Number(ticket.id)
        && mm.authorRole === 'staff' && mm.internal !== true);
    const first = messages.sort((a, b) => String(a.at).localeCompare(String(b.at)))[0] ?? null;
    if (first) responses.push((new Date(first.at) - new Date(ticket.createdOnUtc)) / HOUR);
  }
  const median = responses.length === 0
    ? null
    : (() => {
      const sorted = [...responses].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      return Math.round((sorted.length % 2 === 0
        ? (sorted[middle - 1] + sorted[middle]) / 2
        : sorted[middle]) * 10) / 10;
    })();
  const when = at ? new Date(at) : new Date();
  const rows = channels.map((channel) => {
    const hours = channel.openingHours ?? null;
    let open = true;
    let nextOpening = null;
    if (hours) {
      const day = when.getUTCDay();
      const today = (hours.days ?? [1, 2, 3, 4, 5]).includes(day);
      const hour = when.getUTCHours();
      open = today && hour >= Number(hours.from ?? 0) && hour < Number(hours.to ?? 24);
      if (!open) {
        const next = new Date(when);
        next.setUTCHours(Number(hours.from ?? 9), 0, 0, 0);
        if (next <= when) next.setUTCDate(next.getUTCDate() + 1);
        nextOpening = next.toISOString();
      }
    }
    return {
      code: channel.code,
      kind: channel.kind,
      name: channel.name,
      value: channel.value,
      openingHours: hours,
      open,
      nextOpening,
      messageKey: open ? null : 'Crm.ChannelClosed',
      message: open ? null : resource('Crm.ChannelClosed'),
    };
  });
  const known = stated && median !== null;
  return {
    ok: true,
    channels: rows,
    waitTimeHours: known ? median : null,
    waitTimeKnown: known,
    waitTimeWindowStated: stated,
    waitTimeSetting: 'crm.waittimewindowdays',
    waitTimeFormula: 'the median first-response time over the trailing window',
    waitTimeMessageKey: known ? null : 'Crm.WaitTimeUnknown',
    waitTimeMessage: median === null ? resource('Crm.WaitTimeUnknown') : null,
    windowStated: stated,
    setting: 'crm.waittimewindowdays',
    median: 'the median first-response time over the trailing window',
  };
}

/* ======================================= PRD-CRM-013 the forums ======================= */

/** AC-CRM-013-01-01, 02-01 and 02-02: the bundled forums, as the settings allow. */
export async function forumPostAsync({
  forumId, subject, body, customer = null, storeId = 1,
}) {
  const enabled = await getSettingAsync('forumsettings.forumsenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false,
      available: false,
      setting: 'forumsettings.forumsenabled',
      message: 'the forums are not switched on for this shop',
    };
  }
  if (!customer?.id) return { ok: false, message: 'sign in to post' };
  const topic = await repository('ForumTopic').insertAsync({
    forumId: Number(forumId),
    subject,
    customerId: customer.id,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const post = await repository('ForumPost').insertAsync({
    topicId: topic.id,
    customerId: customer.id,
    text: body,
    createdOnUtc: now(),
  });
  return {
    ok: true, topic, post, published: true, plugin: 'the bundled Misc.Forums plugin',
  };
}

export async function moderateForumPostAsync({
  postId, action = 'edit', text = null, customer = null, storeId = 1,
}) {
  const roles = customer?.roles ?? [];
  const moderator = roles.includes('ForumModerators');
  const manager = await authorizeAsync('Forums.Manage', customer);
  if (!moderator && !manager) {
    return {
      ok: false, denied: true, message: 'only a forum moderator or a forum manager may do this',
    };
  }
  const post = await repository('ForumPost').getByIdAsync(Number(postId));
  if (!post) return { ok: false, message: 'no such post' };
  if (action === 'delete') {
    await repository('ForumPost').deleteAsync(Number(postId));
    return { ok: true, deleted: true, by: moderator ? 'a forum moderator' : 'a forum manager' };
  }
  const saved = await repository('ForumPost').updateAsync({
    ...post, text: text ?? post.text, editedOnUtc: now(),
  });
  return { ok: true, post: saved, applied: true };
}

export async function saveForumGroupAsync({
  name, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Forums.Manage', customer)) return denied('Forums.Manage');
  const group = await repository('ForumGroup').insertAsync({
    name, createdOnUtc: now(), storeId: Number(storeId),
  });
  return { ok: true, group, saved: true };
}
