// PRD-CRM-001 help desk ticketing and PRD-CRM-006 ticket collaboration and audit.
//
// The help desk itself is a licensed plugin (decision LIC-01 / P-2): the prototype builds the
// in-house equivalent behind the same adapter contract (IC-CRM-01), so every other feature calls
// only the adapter and replacing the plugin needs a new adapter and nothing else.
//
// BR-CRM-005: attachments are checked only by the ADM-008 upload policy, and the ownership rule
// sits on the one SEC-002 download filter.
// BR-CRM-010: the timers belong to the SLA component of CRM-014.
// AUD-CRM-001: every change to a ticket is audited through SEC-004.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync, auditTrailAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { registerProvider } from '../../../core/providers.js';
import { checkUploadAsync, registerUploadContextAsync } from '../../product-adm/services/uploads.js';

const now = () => new Date().toISOString();
const HOUR = 3600000;
const ticketRepo = () => repository('SupportTicket');
const messageRepo = () => repository('TicketMessage');
const linkRepo = () => repository('TicketLink');
const categoryRepo = () => repository('TicketCategory');

export const TICKETS_VIEW = 'Support.Core.Tickets.View';
export const TICKETS_EDIT = 'Support.Core.Tickets.CreateEditDelete';
export const PUBLIC_TICKETS = 'Support.Core.PublicStore.Tickets';
export const ROUTING_EDIT = 'Support.Core.Routing.CreateEditDelete';

export const ATTACHMENT_CONTEXT = 'ticket-attachment';

/** SM-CRM-01 */
export const TICKET_STATE = {
  New: 'New',
  Open: 'Open',
  AwaitingCustomer: 'AwaitingCustomer',
  Escalated: 'Escalated',
  Resolved: 'Resolved',
  Closed: 'Closed',
  Merged: 'Merged',
};

const TRANSITIONS = {
  New: ['Open', 'Escalated', 'Merged', 'Resolved'],
  Open: ['AwaitingCustomer', 'Escalated', 'Resolved', 'Merged'],
  AwaitingCustomer: ['Open', 'Merged', 'Resolved'],
  Escalated: ['Open', 'Resolved'],
  Resolved: ['Open', 'Closed'],
  Closed: [],
  Merged: [],
};

export const CHANNELS = ['Web form', 'E-mail', 'Phone', 'WhatsApp', 'WeChat', 'Chat', 'Outlet', 'Issue form'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** The statuses of the licensed plugin each product status maps to (AC-CRM-001-02-02). */
export const PLUGIN_STATUS_FOR = {
  New: 'Open',
  Open: 'Open',
  AwaitingCustomer: 'Pending',
  Escalated: 'Open',
  Resolved: 'Solved',
  Closed: 'Closed',
  Merged: 'Closed',
};

export async function registerAttachmentContextAsync() {
  return registerUploadContextAsync({
    code: ATTACHMENT_CONTEXT,
    owningFeature: 'PRD-CRM-001',
    coveredActions: ['Crm/Ticket/Attachment', 'CommonController.ContactUsSend'],
    ownEndpoint: true,
    allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg', 'docx', 'txt'],
    maxSizeKb: 4096,
    scanEnabled: true,
    failMode: 'reject',
  });
}

/** AC-CRM-001-04-03 and BR-CRM-005: the rule the one SEC-002 filter asks. */
export function registerDownloadRule() {
  return registerProvider('IC-SEC-05', {
    area: 'CRM',
    feature: 'PRD-CRM-001',
    name: 'an attachment of a support ticket',
    fn: async ({ downloadGuid, requester = null }) => {
      const download = await repository('Download')
        .getOneAsync((d) => d.downloadGuid === downloadGuid);
      if (!download) return { claimed: false };
      const message = await messageRepo()
        .getOneAsync((mm) => (mm.attachments ?? [])
          .some((a) => Number(a.downloadId) === Number(download.id)));
      if (!message) return { claimed: false };
      const ticket = await ticketRepo().getByIdAsync(Number(message.ticketId));
      if (!ticket) return { claimed: false };
      const staff = requester ? await authorizeAsync(TICKETS_VIEW, requester) : false;
      if (staff) {
        return { claimed: true, decision: 'Allow', reason: 'a staff user holding Support.Core.Tickets.View' };
      }
      if (requester?.id && Number(ticket.customerId ?? -1) === Number(requester.id)) {
        return { claimed: true, decision: 'Allow', reason: 'the customer of the ticket' };
      }
      return { claimed: true, decision: 'Deny', reason: 'the attachment belongs to another ticket' };
    },
  });
}

/* ================================================ the categories and issue types ======= */

export async function saveCategoryAsync({
  code, name = null, issueType = false, needsItemRemedy = false, defaultDepartment = null,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(ROUTING_EDIT, customer)) return denied(ROUTING_EDIT);
  if (!code) return { ok: false, message: 'a category needs a code', nothingChanged: true };
  const existing = await categoryRepo().getOneAsync((c) => c.code === code
    && Number(c.storeId ?? storeId) === Number(storeId));
  const row = {
    code,
    name: name ?? code,
    issueType: issueType === true,
    needsItemRemedy: needsItemRemedy === true,
    defaultDepartment,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await categoryRepo().updateAsync({ ...existing, ...row })
    : await categoryRepo().insertAsync(row);
  return { ok: true, category: saved };
}

export const categoriesAsync = ({ storeId = 1, issueTypesOnly = false } = {}) => categoryRepo()
  .getAllAsync((c) => Number(c.storeId ?? storeId) === Number(storeId)
    && (issueTypesOnly !== true || c.issueType === true));

/* ================================================ IC-CRM-01 CreateTicket ============== */

async function numberForAsync() {
  const count = (await ticketRepo().getAllAsync(() => true)).length + 1;
  return `TKT-${new Date().getFullYear()}-${String(count).padStart(5, '0')}`;
}

/**
 * AC-CRM-001-01-01, 01-02, 04-01, 04-02 and AC-CRM-002-05-02: a ticket from any channel, with
 * its acknowledgement queued, its attachments checked by ADM-008, and a possible duplicate
 * flagged for an agent rather than merged.
 */
export async function createTicketAsync({
  channel = 'Web form', customerId = null, customerEmail = null, customerPhone = null,
  category = null, subject, body = null, attachments = [], orderId = null, orderSnapshot = null,
  outlet = null, agent = null, vendorId = null, type = 'Request', channelMessageId = null,
  complaintReference = null, priority = null, customer = null, storeId = 1, antivirus = null,
  system = false, gateways = null,
}) {
  if (!CHANNELS.includes(channel)) {
    return { ok: false, message: `${channel} is not a support channel`, nothingChanged: true };
  }
  if (!subject) return { ok: false, message: 'a ticket needs a subject', nothingChanged: true };
  if (!system && customer && !await authorizeAsync(PUBLIC_TICKETS, customer)
    && !await authorizeAsync(TICKETS_EDIT, customer)) {
    return denied(PUBLIC_TICKETS);
  }
  // BR-CRM-003: the same channel message never makes two tickets. The id is kept on the ticket as
  // well as on the message, because a message with no body stores no message row.
  if (channelMessageId) {
    const seen = await messageRepo().getOneAsync((mm) => mm.channelMessageId === channelMessageId)
      ?? await ticketRepo().getOneAsync((t) => t.channelMessageId === channelMessageId);
    if (seen) {
      return {
        ok: true,
        duplicate: true,
        createdNothing: true,
        ticketId: seen.ticketId ?? seen.id,
        rule: 'BR-CRM-003',
      };
    }
  }
  // the owner is the customer named, or by e-mail address, or the signed-in shopper who asked
  const owner = customerId !== null
    ? await repository('Customer').getByIdAsync(Number(customerId))
    : (customerEmail
      ? await repository('Customer').getOneAsync((c) => c.email === customerEmail)
      : (customer?.id ? await repository('Customer').getByIdAsync(Number(customer.id)) : null));
  const order = orderId === null ? null : await repository('Order').getByIdAsync(Number(orderId));
  // the attachments: ADM-008 decides the type, the size and the scan, and CRM only counts them
  const limit = await getSettingAsync('crm.attachmentlimitperticket', storeId);
  const limitStated = limit !== undefined && limit !== null;
  if (limitStated && attachments.length > Number(limit)) {
    return {
      ok: false,
      messageKey: 'Crm.AttachmentLimit',
      message: resource('Crm.AttachmentLimit'),
      limit: Number(limit),
      nothingChanged: true,
    };
  }
  const stored = [];
  for (const file of attachments) {
    // eslint-disable-next-line no-await-in-loop
    const check = await checkUploadAsync({
      contextCode: ATTACHMENT_CONTEXT,
      fileName: file.fileName,
      bytes: Buffer.from(file.bytes ?? Buffer.alloc(0)),
      antivirus,
      actor: customer?.email ?? customerEmail ?? 'the shopper',
    });
    if (check.ok !== true) {
      return {
        ...check, stored: false, checkedBy: 'PRD-ADM-008', contract: 'IC-ADM-08', created: 0,
      };
    }
    // eslint-disable-next-line no-await-in-loop
    const download = await repository('Download').insertAsync({
      downloadGuid: `crm-${Date.now()}-${stored.length + 1}`,
      filename: file.fileName,
      bytes: Buffer.from(file.bytes ?? Buffer.alloc(0)),
      bytesLength: Buffer.from(file.bytes ?? Buffer.alloc(0)).length,
    });
    stored.push({
      downloadId: download.id,
      fileName: download.filename,
      checkedBy: 'IC-ADM-08 CheckUpload',
      context: ATTACHMENT_CONTEXT,
    });
  }

  const number = await numberForAsync();
  const ticket = await ticketRepo().insertAsync({
    number,
    channel,
    type,
    status: TICKET_STATE.New,
    pluginStatus: PLUGIN_STATUS_FOR.New,
    category,
    subject,
    customerId: owner?.id ?? null,
    customerEmail: customerEmail ?? owner?.email ?? null,
    customerPhone,
    orderId: order?.id ?? null,
    orderNumber: order?.orderNumber ?? null,
    orderSnapshot,
    outlet,
    agent,
    vendorId: vendorId === null ? null : Number(vendorId),
    complaintReference,
    channelMessageId,
    // the starting priority is a setting; the PRD states no value, so there is no hidden default
    priority: priority ?? await getSettingAsync('crm.defaultpriority', storeId) ?? null,
    escalationLevel: 0,
    createdOnUtc: now(),
    lastUpdatedOnUtc: now(),
    storeId: Number(storeId),
  });
  if (body || stored.length > 0) {
    await messageRepo().insertAsync({
      ticketId: ticket.id,
      channel,
      channelMessageId,
      author: customer?.email ?? customerEmail ?? 'the shopper',
      authorRole: 'customer',
      body,
      attachments: stored,
      internal: false,
      at: now(),
      storeId: Number(storeId),
    });
  }
  await auditAsync({
    event: 'AUD-CRM-001',
    area: 'CRM',
    feature: 'PRD-CRM-001',
    entity: 'SupportTicket',
    entityId: ticket.id,
    actor: customer?.email ?? customerEmail ?? 'the shopper',
    storeId,
    after: {
      number, channel, status: TICKET_STATE.New, category, subject,
    },
  });

  // AC-CRM-002-05-02: a possible duplicate is flagged, never merged
  const windowHours = await getSettingAsync('crm.duplicatewindowhours', storeId);
  let duplicateOf = null;
  if (windowHours !== undefined && windowHours !== null && owner?.id) {
    const since = Date.now() - Number(windowHours) * HOUR;
    duplicateOf = (await ticketRepo().getAllAsync((t) => Number(t.customerId ?? -1) === Number(owner.id)
      && Number(t.id) !== Number(ticket.id)
      && t.category === category
      && Number(t.orderId ?? -1) === Number(order?.id ?? -1)
      && ![TICKET_STATE.Closed, TICKET_STATE.Merged].includes(t.status)
      && new Date(t.createdOnUtc).getTime() >= since))[0] ?? null;
    if (duplicateOf) {
      await ticketRepo().updateAsync({ ...ticket, possibleDuplicateOf: duplicateOf.id });
      await ticketRepo().updateAsync({ ...duplicateOf, possibleDuplicateOf: ticket.id });
    }
  }

  // CRM-014 routes it and starts its timers
  const { routeTicketAsync, startTimersForTicketAsync } = await import('./routing.js');
  const routed = await routeTicketAsync({ ticketId: ticket.id, storeId });
  const timers = await startTimersForTicketAsync({ ticketId: ticket.id, storeId });

  // the acknowledgement, queued at creation and sent by the task within the window
  const acknowledgement = await queueAcknowledgementAsync({
    ticketId: ticket.id, storeId, gateways,
  });

  return {
    ok: true,
    ticket: await ticketRepo().getByIdAsync(Number(ticket.id)),
    ticketId: ticket.id,
    number,
    status: TICKET_STATE.New,
    attachments: stored.length,
    attachmentsCheckedBy: 'PRD-ADM-008',
    attachmentLimitStated: limitStated,
    messageKey: 'Crm.TicketCreated',
    message: resource('Crm.TicketCreated'),
    routing: routed,
    timers,
    acknowledgement,
    duplicate: duplicateOf === null ? null : {
      ticketId: duplicateOf.id,
      messageKey: 'Crm.PossibleDuplicate',
      message: resource('Crm.PossibleDuplicate'),
      mergedAutomatically: false,
    },
    stateMachine: 'SM-CRM-01',
    contract: 'IC-CRM-01',
  };
}

/** AC-CRM-001-01-02: the acknowledgement is queued at creation and sent within the window. */
export async function queueAcknowledgementAsync({ ticketId, storeId = 1, gateways = null }) {
  const windowMinutes = await getSettingAsync('crm.acknowledgementwindowminutes', storeId);
  const stated = windowMinutes !== undefined && windowMinutes !== null;
  const job = await repository('TicketAcknowledgement').insertAsync({
    ticketId: Number(ticketId),
    status: 'Queued',
    dueByUtc: stated
      ? new Date(Date.now() + Number(windowMinutes) * 60000).toISOString()
      : null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    queued: true,
    job,
    windowStated: stated,
    setting: 'crm.acknowledgementwindowminutes',
    sentBy: 'the CRM acknowledgement task, through PRD-TRK-005',
  };
}

export async function runAcknowledgementTaskAsync({ storeId = 1, gateways = null } = {}) {
  const jobs = await repository('TicketAcknowledgement')
    .getAllAsync((j) => j.status === 'Queued' && Number(j.storeId ?? storeId) === Number(storeId));
  const sent = [];
  const failed = [];
  for (const job of jobs) {
    // eslint-disable-next-line no-await-in-loop
    const ticket = await ticketRepo().getByIdAsync(Number(job.ticketId));
    if (!ticket) continue;
    // eslint-disable-next-line no-await-in-loop
    const { dueTimesForAsync } = await import('./routing.js');
    // eslint-disable-next-line no-await-in-loop
    const due = await dueTimesForAsync({ subjectType: 'Ticket', subjectId: ticket.id, storeId });
    let answer = null;
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      // eslint-disable-next-line no-await-in-loop
      answer = await sendEventAsync({
        code: 'Ticket.Created',
        to: ticket.customerEmail,
        tokens: {
          'Ticket.Number': ticket.number,
          'Ticket.ExpectedResponse': due.firstResponseDueUtc ?? 'as soon as we can',
          'Ticket.HowToFollowUp': 'open My account, My tickets',
        },
        storeId,
        gateways,
      });
    } catch (err) { answer = { ok: false, message: err.message }; }
    const ok = answer?.ok !== false;
    // eslint-disable-next-line no-await-in-loop
    await repository('TicketAcknowledgement').updateAsync({
      ...job,
      status: ok ? 'Sent' : 'Retry',
      attempts: Number(job.attempts ?? 0) + 1,
      message: ok ? null : (answer?.message ?? 'the engine refused'),
      sentOnUtc: ok ? now() : null,
    });
    if (ok) sent.push(ticket.number);
    else failed.push({ ticket: ticket.number, message: answer?.message ?? null });
  }
  return {
    ok: true,
    sent: sent.length,
    tickets: sent,
    retried: failed.length,
    failures: failed,
    loggedThrough: 'PRD-TRK-007',
  };
}

/* ================================================ the ticket itself =================== */

export const ticketsAsync = ({
  storeId = 1, status = null, customerId = null, category = null, department = null,
} = {}) => ticketRepo()
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId)
    && (status === null || t.status === status)
    && (customerId === null || Number(t.customerId ?? -1) === Number(customerId))
    && (category === null || t.category === category)
    && (department === null || t.department === department));

export const ticketAsync = (ticketId) => ticketRepo().getByIdAsync(Number(ticketId));

export const messagesAsync = (ticketId) => messageRepo()
  .getAllAsync((mm) => Number(mm.ticketId) === Number(ticketId));

/** AC-CRM-001-02-01: the assignment, notified and audited. */
export async function assignTicketAsync({
  ticketId, agent = null, department = null, customer = null, storeId = 1, system = false,
  gateways = null,
}) {
  if (!system && !await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  if ([TICKET_STATE.Closed, TICKET_STATE.Merged].includes(ticket.status)) {
    return { ok: false, message: `a ${ticket.status} ticket is not assigned`, nothingChanged: true };
  }
  const saved = await ticketRepo().updateAsync({
    ...ticket,
    assignedAgent: agent ?? ticket.assignedAgent ?? null,
    department: department ?? ticket.department ?? null,
    lastUpdatedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-CRM-001',
    area: 'CRM',
    feature: 'PRD-CRM-001',
    entity: 'SupportTicket',
    entityId: ticket.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: { assignedAgent: ticket.assignedAgent ?? null, department: ticket.department ?? null },
    after: { assignedAgent: saved.assignedAgent, department: saved.department },
  });
  let told = false;
  if (agent) {
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      await sendEventAsync({
        code: 'Support.Core.AccountManagerAssigned',
        to: agent,
        tokens: { 'Ticket.Number': ticket.number },
        storeId,
        gateways,
      });
      told = true;
    } catch { /* the engine decides */ }
  }
  // the first assignment opens the ticket and stops the first-response clock
  let opened = null;
  if (ticket.status === TICKET_STATE.New) {
    opened = await changeStatusAsync({
      ticketId: ticket.id, to: TICKET_STATE.Open, customer, storeId, system: true,
    });
  }
  return {
    ok: true,
    ticket: await ticketAsync(ticket.id),
    assignee: saved.assignedAgent,
    department: saved.department,
    assigneeNotified: told,
    status: opened?.status ?? saved.status,
  };
}

/** AC-CRM-001-02-02: only the transitions of SM-CRM-01, with the plugin status mapped. */
export async function changeStatusAsync({
  ticketId, to, resolutionNote = null, outcome = null, customer = null, storeId = 1,
  system = false, gateways = null,
}) {
  if (!system && !await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  if (!TICKET_STATE[to]) {
    return { ok: false, message: `${to} is not a ticket status`, nothingChanged: true };
  }
  const allowed = TRANSITIONS[ticket.status] ?? [];
  if (!allowed.includes(to)) {
    return {
      ok: false,
      message: `a ${ticket.status} ticket cannot become ${to}`,
      allowed,
      nothingChanged: true,
      stateMachine: 'SM-CRM-01',
    };
  }
  // AC-CRM-004-01-02: a complaint closes only with an outcome and a notification
  if (ticket.type === 'Complaint' && [TICKET_STATE.Resolved, TICKET_STATE.Closed].includes(to)
    && !(outcome ?? ticket.outcome)) {
    return {
      ok: false,
      messageKey: 'Crm.ComplaintOutcomeRequired',
      message: resource('Crm.ComplaintOutcomeRequired'),
      nothingChanged: true,
    };
  }
  const saved = await ticketRepo().updateAsync({
    ...ticket,
    status: to,
    pluginStatus: PLUGIN_STATUS_FOR[to],
    resolutionNote: resolutionNote ?? ticket.resolutionNote ?? null,
    outcome: outcome ?? ticket.outcome ?? null,
    resolvedOnUtc: to === TICKET_STATE.Resolved ? now() : ticket.resolvedOnUtc ?? null,
    closedOnUtc: to === TICKET_STATE.Closed ? now() : ticket.closedOnUtc ?? null,
    lastUpdatedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-CRM-001',
    area: 'CRM',
    feature: 'PRD-CRM-006',
    entity: 'SupportTicket',
    entityId: ticket.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: { status: ticket.status },
    after: { status: to, resolutionNote, outcome },
  });
  // the timers of CRM-014 follow the status
  const { onSubjectStateAsync } = await import('./routing.js');
  const timers = await onSubjectStateAsync({
    subjectType: 'Ticket', subjectId: ticket.id, state: to, storeId,
  });
  let told = null;
  if (to === TICKET_STATE.Resolved) {
    const { sendRatingInvitationAsync } = await import('./analytics.js');
    told = await sendRatingInvitationAsync({ ticketId: ticket.id, storeId, gateways });
  }
  if (to === TICKET_STATE.Closed || to === TICKET_STATE.Resolved) {
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      await sendEventAsync({
        code: to === TICKET_STATE.Resolved ? 'Ticket.Resolved' : 'Ticket.StatusChanged',
        to: ticket.customerEmail,
        tokens: { 'Ticket.Number': ticket.number, 'Ticket.Status': to },
        storeId,
        gateways,
      });
    } catch { /* the engine decides */ }
  }
  return {
    ok: true,
    ticket: saved,
    status: to,
    pluginStatus: saved.pluginStatus,
    timers,
    ratingInvitation: told,
    customerNotified: [TICKET_STATE.Resolved, TICKET_STATE.Closed].includes(to),
    stateMachine: 'SM-CRM-01',
  };
}

/** AC-CRM-001-02-04: the auto-close of a resolved ticket nobody answered. */
export async function runAutoCloseTaskAsync({ storeId = 1, at = null } = {}) {
  const days = await getSettingAsync('crm.autoclosedays', storeId);
  const stated = days !== undefined && days !== null;
  if (!stated) {
    return {
      ok: true,
      closed: 0,
      periodStated: false,
      setting: 'crm.autoclosedays',
      note: 'no auto-close period is configured, so a resolved ticket stays resolved',
    };
  }
  const when = at ? new Date(at) : new Date();
  const closed = [];
  for (const ticket of await ticketsAsync({ storeId, status: TICKET_STATE.Resolved })) {
    const resolved = new Date(ticket.resolvedOnUtc ?? ticket.lastUpdatedOnUtc ?? now());
    if (when.getTime() - resolved.getTime() < Number(days) * 24 * HOUR) continue;
    // eslint-disable-next-line no-await-in-loop
    const out = await changeStatusAsync({
      ticketId: ticket.id, to: TICKET_STATE.Closed, storeId, system: true,
    });
    if (out.ok === true) closed.push(ticket.number);
  }
  return {
    ok: true, closed: closed.length, tickets: closed, periodStated: true, setting: 'crm.autoclosedays',
  };
}

/* ================================================ the messages and the notes =========== */

/** AC-CRM-002-06-01 and AC-CRM-006-01-01: a message, a note or a call, in the ticket history. */
export async function addMessageAsync({
  ticketId, body, channel = null, author = null, authorRole = 'staff', internal = false,
  attachments = [], channelMessageId = null, callDetails = null, answerVersionId = null,
  customer = null, storeId = 1, antivirus = null, system = false, gateways = null,
}) {
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const isCustomer = customer?.id && Number(ticket.customerId ?? -1) === Number(customer.id);
  if (!system && !isCustomer && !await authorizeAsync(TICKETS_EDIT, customer)) {
    return denied(TICKETS_EDIT);
  }
  if (internal === true && !system && !await authorizeAsync(TICKETS_EDIT, customer)) {
    return denied(TICKETS_EDIT);
  }
  if ([TICKET_STATE.Closed, TICKET_STATE.Merged].includes(ticket.status)) {
    return {
      ok: false, message: `a ${ticket.status} ticket takes no more messages`, nothingChanged: true,
    };
  }
  const limit = await getSettingAsync('crm.attachmentlimitperticket', storeId);
  if (limit !== undefined && limit !== null) {
    const already = (await messagesAsync(ticket.id))
      .reduce((sum, mm) => sum + (mm.attachments ?? []).length, 0);
    if (already + attachments.length > Number(limit)) {
      return {
        ok: false,
        messageKey: 'Crm.AttachmentLimit',
        message: resource('Crm.AttachmentLimit'),
        limit: Number(limit),
        nothingChanged: true,
      };
    }
  }
  const stored = [];
  for (const file of attachments) {
    // eslint-disable-next-line no-await-in-loop
    const check = await checkUploadAsync({
      contextCode: ATTACHMENT_CONTEXT,
      fileName: file.fileName,
      bytes: Buffer.from(file.bytes ?? Buffer.alloc(0)),
      antivirus,
      actor: customer?.email ?? author ?? 'staff',
    });
    if (check.ok !== true) {
      return {
        ...check, stored: false, checkedBy: 'PRD-ADM-008', contract: 'IC-ADM-08',
      };
    }
    // eslint-disable-next-line no-await-in-loop
    const download = await repository('Download').insertAsync({
      downloadGuid: `crm-${ticket.id}-${Date.now()}-${stored.length + 1}`,
      filename: file.fileName,
      bytes: Buffer.from(file.bytes ?? Buffer.alloc(0)),
      bytesLength: Buffer.from(file.bytes ?? Buffer.alloc(0)).length,
    });
    stored.push({
      downloadId: download.id,
      fileName: download.filename,
      checkedBy: 'IC-ADM-08 CheckUpload',
      context: ATTACHMENT_CONTEXT,
    });
  }
  const message = await messageRepo().insertAsync({
    ticketId: ticket.id,
    channel: channel ?? ticket.channel,
    channelMessageId,
    author: author ?? customer?.email ?? 'staff',
    authorRole: isCustomer ? 'customer' : authorRole,
    body,
    attachments: stored,
    internal: internal === true,
    callDetails,
    answerVersionId: answerVersionId ?? null,
    at: now(),
    storeId: Number(storeId),
  });
  await ticketRepo().updateAsync({ ...ticket, lastUpdatedOnUtc: now() });
  await auditAsync({
    event: 'AUD-CRM-001',
    area: 'CRM',
    feature: 'PRD-CRM-006',
    entity: 'SupportTicket',
    entityId: ticket.id,
    actor: message.author,
    storeId,
    after: { message: message.id, internal: message.internal, channel: message.channel },
  });
  // AC-CRM-001-03-03: a customer reply on a waiting ticket opens it again
  let status = null;
  if (isCustomer && ticket.status === TICKET_STATE.AwaitingCustomer) {
    status = await changeStatusAsync({
      ticketId: ticket.id, to: TICKET_STATE.Open, storeId, system: true,
    });
  }
  if (isCustomer && ticket.status === TICKET_STATE.Resolved) {
    status = await changeStatusAsync({
      ticketId: ticket.id, to: TICKET_STATE.Open, storeId, system: true,
    });
  }
  // the first staff reply opens a new ticket and stops the first-response clock
  if (!isCustomer && ticket.status === TICKET_STATE.New && internal !== true) {
    status = await changeStatusAsync({
      ticketId: ticket.id, to: TICKET_STATE.Open, storeId, system: true,
    });
  }
  return {
    ok: true,
    message,
    internal: message.internal,
    visibleToCustomer: message.internal !== true,
    attachments: stored.length,
    attachmentsCheckedBy: 'PRD-ADM-008',
    status: status?.status ?? ticket.status,
    timerResumed: status?.timers ?? null,
  };
}

/** AC-CRM-001-03-01, 03-02 and AC-CRM-006-01-02: the shopper's own tickets, without the notes. */
export async function myTicketsAsync({ customer = null, storeId = 1 }) {
  if (!customer?.id) return { ok: false, message: 'sign in to see your tickets' };
  const rows = await ticketsAsync({ storeId, customerId: customer.id });
  const tickets = [];
  for (const ticket of rows) {
    // eslint-disable-next-line no-await-in-loop
    const messages = (await messagesAsync(ticket.id))
      .filter((mm) => mm.internal !== true)
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    tickets.push({
      number: ticket.number,
      subject: ticket.subject,
      status: ticket.status,
      lastUpdate: ticket.lastUpdatedOnUtc,
      conversation: messages.map((mm) => ({
        author: mm.authorRole === 'customer' ? 'you' : 'our team',
        channel: mm.channel,
        body: mm.body,
        at: mm.at,
        attachments: (mm.attachments ?? []).map((a) => a.fileName),
      })),
    });
  }
  return { ok: true, tickets, internalNotesIncluded: false };
}

export async function ticketForCustomerAsync({ number, customer = null, storeId = 1 }) {
  const ticket = await ticketRepo().getOneAsync((t) => t.number === number
    && Number(t.storeId ?? storeId) === Number(storeId));
  if (!ticket) return { ok: false, message: 'no such ticket' };
  if (!customer?.id || Number(ticket.customerId ?? -1) !== Number(customer.id)) {
    return {
      ok: false, denied: true, message: 'that ticket belongs to another customer', shown: false,
    };
  }
  const mine = await myTicketsAsync({ customer, storeId });
  return {
    ok: true,
    ticket: mine.tickets.find((t) => t.number === number) ?? null,
    internalNotesIncluded: false,
  };
}

/** AC-CRM-002-05-01: the merge. */
export async function mergeTicketsAsync({
  sourceId, targetId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const source = await ticketAsync(sourceId);
  const target = await ticketAsync(targetId);
  if (!source || !target) return { ok: false, message: 'both tickets must exist' };
  if (Number(source.id) === Number(target.id)) {
    return { ok: false, message: 'a ticket cannot be merged into itself', nothingChanged: true };
  }
  if (![TICKET_STATE.New, TICKET_STATE.Open, TICKET_STATE.AwaitingCustomer].includes(source.status)) {
    return {
      ok: false, message: `a ${source.status} ticket cannot be merged`, nothingChanged: true,
    };
  }
  const moved = await messagesAsync(source.id);
  for (const message of moved) {
    // eslint-disable-next-line no-await-in-loop
    await messageRepo().updateAsync({ ...message, ticketId: target.id, mergedFrom: source.id });
  }
  const savedSource = await ticketRepo().updateAsync({
    ...source, status: TICKET_STATE.Merged, pluginStatus: PLUGIN_STATUS_FOR.Merged, mergedIntoId: target.id,
  });
  await auditAsync({
    event: 'AUD-CRM-002',
    area: 'CRM',
    feature: 'PRD-CRM-002',
    entity: 'SupportTicket',
    entityId: source.id,
    actor: customer?.email ?? null,
    storeId,
    after: { mergedInto: target.number, messagesMoved: moved.length },
  });
  return {
    ok: true,
    source: savedSource,
    target,
    messagesMoved: moved.length,
    status: TICKET_STATE.Merged,
    linkToTarget: target.number,
  };
}

/* ================================================ the links (PRD-CRM-006) ============== */

/** AC-CRM-006-02-01 and 02-02: a case opened from a ticket, or an existing one linked. */
export async function linkObjectAsync({
  ticketId, objectType, objectId, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const existing = await linkRepo().getOneAsync((l) => Number(l.ticketId) === Number(ticket.id)
    && l.objectType === objectType && Number(l.objectId) === Number(objectId));
  const link = existing ?? await linkRepo().insertAsync({
    ticketId: ticket.id,
    objectType,
    objectId: Number(objectId),
    createdBy: customer?.email ?? 'the system',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, link, shownOnBoth: true, ticketNumber: ticket.number,
  };
}

/**
 * AC-CRM-006-02-01 and 02-02: the links of a ticket, each with the current status of the record
 * it points at, so the ticket shows the case link and its status.
 */
export async function linksAsync(ticketId) {
  const rows = await linkRepo()
    .getAllAsync((l) => Number(l.ticketId) === Number(ticketId));
  const out = [];
  for (const link of rows) {
    // eslint-disable-next-line no-await-in-loop
    const row = await repository(link.objectType).getByIdAsync(Number(link.objectId))
      .catch(() => null);
    out.push({
      ...link,
      reference: row?.reference ?? row?.number ?? row?.customNumber ?? row?.orderNumber ?? null,
      status: row?.status ?? row?.returnRequestStatus ?? row?.orderStatus ?? null,
    });
  }
  return out;
}

export async function openCaseFromTicketAsync({
  ticketId, type = 'OrderIssue', customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const { providers } = await import('../../../core/providers.js');
  const [ret] = providers('IC-RET-01');
  if (!ret) {
    return {
      ok: false,
      hostInstalled: false,
      owner: 'PRD-RET-007',
      note: 'PRD-RET-007 owns the dispute cases and is not installed in this wave',
    };
  }
  const opened = await ret.fn({
    operation: 'OpenCase',
    type,
    orderId: ticket.orderId,
    itemIds: [],
    sourceModule: 'CRM',
    sourceReference: `ticket ${ticket.number}`,
    raisedBy: customer?.email ?? ticket.customerEmail,
    description: ticket.subject,
    ticketId: ticket.id,
    storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  if (opened?.ok !== true) return { ok: false, message: opened?.message ?? 'the case was not opened' };
  await linkObjectAsync({
    ticketId: ticket.id, objectType: 'DisputeCase', objectId: opened.caseId, storeId, system: true,
  });
  await repository('DisputeCase').updateAsync({
    ...(await repository('DisputeCase').getByIdAsync(Number(opened.caseId))),
    ticketId: ticket.id,
    ticketNumber: ticket.number,
  });
  return {
    ok: true,
    caseId: opened.caseId,
    caseNumber: opened.number,
    ticketNumber: ticket.number,
    linkedBothWays: true,
    contract: 'IC-RET-01',
  };
}

/** AC-CRM-006-03-02: the history of a ticket. */
export async function ticketHistoryAsync({ ticketId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(TICKETS_VIEW, customer)) return denied(TICKETS_VIEW);
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const trail = await auditTrailAsync({ entity: 'SupportTicket', entityId: ticket.id });
  const messages = await messagesAsync(ticket.id);
  return {
    ok: true,
    ticket: { number: ticket.number, status: ticket.status },
    messages,
    history: trail
      .map((a) => ({
        event: a.event, actor: a.actor, at: a.createdOnUtc ?? a.at ?? null, before: a.before ?? null, after: a.after ?? null,
      }))
      .sort((a, b) => String(a.at).localeCompare(String(b.at))),
    writtenThrough: 'the PRD-SEC-004 audit trail',
  };
}

/* ================================================ IC-CRM-01 the adapter =============== */

/**
 * AC-CRM-001-06-01: the one adapter every other feature calls. The help desk is a licensed
 * plugin (P-2): this is the in-house equivalent behind the same operations, so replacing the
 * plugin means a new adapter and no change to CRM-002, CRM-003, CRM-006 or CRM-014.
 */
export function registerTicketAdapter() {
  return registerProvider('IC-CRM-01', {
    area: 'CRM',
    feature: 'PRD-CRM-001',
    name: 'the help-desk adapter (the licensed plugin stands behind it; P-2 substitute)',
    substitute: 'licensed',
    // AC-CRM-006-03-01: where the plugin writes without IRepository<>, the audit record is the
    // adapter's own. Here every write goes through the async repository, and the services audit.
    writesItsOwnAudit: true,
    fn: async (request) => {
      switch (request.operation) {
        case 'CreateTicket': return createTicketAsync({ ...request, system: true });
        case 'AddMessage': return addMessageAsync({ ...request, system: true });
        case 'AddInternalNote': return addMessageAsync({ ...request, internal: true, system: true });
        case 'LogCall': return addMessageAsync({ ...request, channel: 'Phone', system: true });
        case 'Assign': return assignTicketAsync({ ...request, system: true });
        case 'ChangeStatus': return changeStatusAsync({ ...request, system: true });
        case 'Merge': return mergeTicketsAsync({ ...request, customer: { roles: ['Administrators'] } });
        case 'GetTicket': return { ok: true, ticket: await ticketAsync(request.ticketId) };
        case 'GetTickets': return {
          ok: true,
          tickets: await ticketsAsync({
            storeId: request.storeId ?? 1, customerId: request.customerId ?? null,
          }),
        };
        case 'Link': return linkObjectAsync({ ...request, system: true });
        default: return { ok: false, message: `${request.operation} is not an adapter operation` };
      }
    },
  });
}

/** AC-CRM-001-06-02 and IC-CRM-05: the read-only extract views RPT-003 reads. */
export function registerExtractViews() {
  return registerProvider('IC-CRM-05', {
    area: 'CRM',
    feature: 'PRD-CRM-001',
    name: 'the read-only extract views of the help desk',
    fn: async ({ operation = 'GetExtractViews', dataset = null, vendorId = null, from = null, to = null, storeId = 1 }) => {
      if (operation === 'GetComplaintCounts') {
        const tickets = (await ticketsAsync({ storeId }))
          .filter((t) => t.type === 'Complaint'
            && (vendorId === null || Number(t.vendorId ?? -1) === Number(vendorId))
            && (from === null || String(t.createdOnUtc) >= String(from))
            && (to === null || String(t.createdOnUtc).slice(0, 10) <= String(to).slice(0, 10)));
        const byCategory = {};
        for (const ticket of tickets) {
          const key = ticket.category ?? 'not stated';
          byCategory[key] = (byCategory[key] ?? 0) + 1;
        }
        return { ok: true, count: tickets.length, byCategory };
      }
      const views = {
        Tickets: async () => (await ticketsAsync({ storeId })).map((t) => ({
          ticketId: t.id,
          number: t.number,
          channel: t.channel,
          category: t.category,
          status: t.status,
          department: t.department ?? null,
          agent: t.assignedAgent ?? null,
          customerId: t.customerId ?? null,
          orderId: t.orderId ?? null,
          vendorId: t.vendorId ?? null,
          createdOnUtc: t.createdOnUtc,
          resolvedOnUtc: t.resolvedOnUtc ?? null,
        })),
        TicketMessagesMeta: async () => (await messageRepo().getAllAsync(() => true)).map((mm) => ({
          messageId: mm.id,
          ticketId: mm.ticketId,
          channel: mm.channel,
          authorRole: mm.authorRole,
          internal: mm.internal === true,
          at: mm.at,
          attachments: (mm.attachments ?? []).length,
        })),
        TicketStatusHistory: async () => (await auditTrailAsync({ event: 'AUD-CRM-001' }))
          .filter((a) => a.after?.status)
          .map((a) => ({
            ticketId: a.entityId, from: a.before?.status ?? null, to: a.after.status, actor: a.actor, at: a.createdOnUtc ?? a.at ?? null,
          })),
        TicketRatings: async () => (await repository('TicketRating').getAllAsync(() => true))
          .map((r) => ({
            ticketId: r.ticketId, rating: r.rating, agent: r.agent ?? null, department: r.department ?? null, at: r.createdOnUtc,
          })),
        FraudReferrals: async () => (await repository('FraudReferral').getAllAsync(() => true))
          .map((r) => ({
            referralId: r.id, subjectType: r.subjectType, subjectId: r.subjectId, status: r.status, at: r.createdOnUtc,
          })),
        CallLogs: async () => (await messageRepo().getAllAsync((mm) => mm.channel === 'Phone'))
          .map((mm) => ({
            messageId: mm.id, ticketId: mm.ticketId, caller: mm.callDetails?.caller ?? null, durationMinutes: mm.callDetails?.durationMinutes ?? null, at: mm.at,
          })),
      };
      if (dataset === null) {
        return { ok: true, datasets: Object.keys(views), readOnly: true };
      }
      if (!views[dataset]) {
        return { ok: false, message: `${dataset} is not an extract view`, datasets: Object.keys(views) };
      }
      return {
        ok: true,
        dataset,
        rows: await views[dataset](),
        readOnly: true,
        independentOfThePlugin: true,
      };
    },
  });
}

/** The V-01 checklist of the licensed plugin (AC-CRM-001-06-03). */
export const V01_CHECKLIST = [
  { item: 'departments', state: 'build item of the CRM extension' },
  { item: 'assignment', state: 'build item of the CRM extension' },
  { item: 'statuses', state: 'passes: SM-CRM-01 with the plugin status mapped' },
  { item: 'attachments with limits', state: 'passes: the ADM-008 policy and the CRM count limit' },
  { item: 'customer ticket list', state: 'passes: My account, My tickets without internal notes' },
  { item: 'e-mails', state: 'passes: the acknowledgement and status messages through PRD-TRK-005' },
  { item: 'auto-close', state: 'passes: the auto-close task' },
  { item: 'IPermissionConfigManager permission names', state: 'passes: the Support.Core.* names of section 4' },
  { item: 'writes through the async IRepository<> members', state: 'passes: every repository call in the prototype is async (VER-500)' },
];

export const v01ChecklistAsync = async () => ({
  ok: true,
  checklist: V01_CHECKLIST,
  note: 'the licensed plugin itself is not installed in the prototype (P-2): the in-house equivalent stands behind IC-CRM-01',
});
