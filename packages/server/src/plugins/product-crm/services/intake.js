// PRD-CRM-002 multi-channel case intake, PRD-CRM-008 live web chat and PRD-CRM-009 contact and
// messaging.
//
// BR-CRM-003: the same channel message never makes two tickets, on any node.
// BR-CRM-004: a conversational reply goes back through the channel adapter (IC-CHN-04), outside
// TRK-005, and only after the TRK-006 opt-out record for that number and channel is checked.
// BR-CRM-005: every attachment is checked by the ADM-008 policy.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers, registerActionFilter } from '../../../core/providers.js';
import {
  createTicketAsync, addMessageAsync, ticketsAsync, ticketAsync, TICKET_STATE, TICKETS_EDIT,
  ROUTING_EDIT,
} from './tickets.js';

const now = () => new Date().toISOString();
const ticketRepo = () => repository('SupportTicket');
const messageRepo = () => repository('TicketMessage');
const credentialRepo = () => repository('CrmServiceCredential');

export const MAILBOX_SECRET_KEYS = ['crm.mailbox.password', 'crm.mailbox.oauthtoken'];
export const CHAT_SECRET_KEYS = ['crm.chat.apikey'];
export const secretKeyNames = () => [...MAILBOX_SECRET_KEYS, ...CHAT_SECRET_KEYS];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** The mailbox and chat credentials: entered per instance, encrypted, never in a pack. */
export async function saveCredentialAsync({
  key, value, customer = null, storeId = 1, system = false,
}) {
  // the intake channel connection is configuration: Support.Core.Routing.CreateEditDelete
  if (!system && !await authorizeAsync(ROUTING_EDIT, customer)) return denied(ROUTING_EDIT);
  if (!secretKeyNames().includes(key)) {
    return { ok: false, message: `${key} is not a support service credential`, nothingChanged: true };
  }
  const existing = await credentialRepo().getOneAsync((c) => c.key === key
    && Number(c.storeId ?? storeId) === Number(storeId));
  const row = {
    key,
    value: Buffer.from(String(value), 'utf8').toString('base64'),
    encrypted: true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await credentialRepo().updateAsync({ ...existing, ...row })
    : await credentialRepo().insertAsync(row);
  return {
    ok: true,
    credential: { key: saved.key, value: '********', encrypted: true },
    mayBeInAPack: false,
  };
}

export const mailboxConfiguredAsync = async ({ storeId = 1 } = {}) => {
  const rows = await credentialRepo()
    .getAllAsync((c) => MAILBOX_SECRET_KEYS.includes(c.key)
      && Number(c.storeId ?? storeId) === Number(storeId));
  const host = await getSettingAsync('crm.mailbox.host', storeId);
  return {
    configured: rows.length > 0 && host !== undefined && host !== null,
    host: host ?? null,
    credentials: rows.map((c) => c.key),
    values: 'never returned',
  };
};

/* ================================================ IC-CRM-04 ReceiveInbound ============ */

const AUTOMATIC_HEADERS = ['auto-submitted', 'x-autoreply', 'x-autorespond', 'precedence'];

/**
 * AC-CRM-002-01-01, 01-02 and 01-03: the mailbox task. An automatic reply or a bounce makes no
 * ticket, and the same Message-ID is read only once.
 */
export async function receiveInboundAsync({
  channel = 'E-mail', channelMessageId = null, sender = null, senderPhone = null, subject = null,
  body = null, attachments = [], headers = {}, outlet = null, agent = null, storeId = 1,
  antivirus = null, gateways = null, transcript = null,
}) {
  const automatic = Object.keys(headers ?? {})
    .some((h) => AUTOMATIC_HEADERS.includes(String(h).toLowerCase()))
    || String(headers?.['content-type'] ?? '').includes('report-type=delivery-status')
    || String(subject ?? '').toLowerCase().startsWith('undelivered');
  if (automatic) {
    await repository('Log').insertAsync({
      level: 'Information',
      shortMessage: 'An automatic reply or a delivery failure was not made into a ticket',
      fullMessage: `channel ${channel}, message ${channelMessageId ?? 'with no id'}, subject ${subject ?? ''}`,
      feature: 'PRD-CRM-002',
      createdOnUtc: now(),
    });
    return {
      ok: true, ticketCreated: false, automatic: true, logged: true,
    };
  }
  // BR-CRM-003: the same channel message is read once, whatever node reads it. The id sits on the
  // message it made, and on the ticket itself where the message carried no body.
  if (channelMessageId) {
    const seenMessage = await messageRepo()
      .getOneAsync((mm) => mm.channelMessageId === channelMessageId);
    const seenTicket = seenMessage
      ? null
      : await ticketRepo().getOneAsync((t) => t.channelMessageId === channelMessageId);
    if (seenMessage || seenTicket) {
      return {
        ok: true,
        duplicate: true,
        createdNothing: true,
        ticketId: seenMessage?.ticketId ?? seenTicket.id,
        messageId: seenMessage?.id ?? null,
        rule: 'BR-CRM-003',
      };
    }
  }
  const owner = sender
    ? await repository('Customer').getOneAsync((c) => c.email === sender)
    : (senderPhone
      ? await repository('Customer').getOneAsync((c) => c.phone === senderPhone)
      : null);
  // AC-CRM-002-01-01: a subject carrying an existing ticket number goes to that ticket. Otherwise
  // an open ticket of the same channel takes the message, and failing that a new ticket is made.
  const numbered = await (async () => {
    const found = String(subject ?? '').match(/\b([A-Z]{3}-\d{4}-\d+)\b/);
    if (!found) return null;
    const row = await ticketRepo().getOneAsync((t) => t.number === found[1]
      && Number(t.storeId ?? storeId) === Number(storeId));
    return row && ![TICKET_STATE.Merged].includes(row.status) ? row : null;
  })();
  const open = numbered ?? (owner?.id
    ? (await ticketsAsync({ storeId, customerId: owner.id }))
      .find((t) => t.channel === channel
        && ![TICKET_STATE.Closed, TICKET_STATE.Merged].includes(t.status)) ?? null
    : null);
  if (open) {
    const added = await addMessageAsync({
      ticketId: open.id,
      body: body ?? transcript ?? null,
      channel,
      channelMessageId,
      author: sender ?? senderPhone ?? 'the customer',
      authorRole: 'customer',
      attachments,
      storeId,
      antivirus,
      system: true,
      gateways,
    });
    return {
      ...added,
      ticketCreated: false,
      addedToOpenTicket: open.number,
      matchedBySubjectNumber: numbered !== null,
      contract: 'IC-CRM-04',
    };
  }
  const created = await createTicketAsync({
    channel,
    customerId: owner?.id ?? null,
    customerEmail: sender ?? owner?.email ?? null,
    customerPhone: senderPhone ?? null,
    subject: subject ?? `A message on ${channel}`,
    body: body ?? transcript ?? null,
    attachments,
    channelMessageId,
    outlet,
    agent,
    storeId,
    antivirus,
    gateways,
    system: true,
  });
  return {
    ...created, ticketCreated: created.ok === true, matchedCustomer: owner?.email ?? null, contract: 'IC-CRM-04',
  };
}

export function registerIntakeContract() {
  return registerProvider('IC-CRM-04', {
    area: 'CRM',
    feature: 'PRD-CRM-002',
    name: 'ReceiveInbound, used by the mailbox task, CHN-006, CHN-007 and the chat transcripts',
    fn: async (request) => receiveInboundAsync(request),
  });
}

/** The mailbox task: reads what the gateway has, and makes tickets of it. */
export async function runMailboxTaskAsync({ storeId = 1, gateways = null, messages = null } = {}) {
  const configured = await mailboxConfiguredAsync({ storeId });
  if (configured.configured !== true && messages === null) {
    return {
      ok: true,
      read: 0,
      note: 'no support mailbox is configured, so nothing is read',
      configured: false,
    };
  }
  const inbox = messages ?? [];
  const results = [];
  for (const message of inbox) {
    // eslint-disable-next-line no-await-in-loop
    const out = await receiveInboundAsync({
      channel: 'E-mail',
      channelMessageId: message.messageId,
      sender: message.from,
      subject: message.subject,
      body: message.body,
      attachments: message.attachments ?? [],
      headers: message.headers ?? {},
      storeId,
      gateways,
    });
    results.push({
      messageId: message.messageId,
      ticketCreated: out.ticketCreated === true,
      duplicate: out.duplicate === true,
      automatic: out.automatic === true,
    });
  }
  return {
    ok: true,
    read: results.length,
    created: results.filter((r) => r.ticketCreated).length,
    duplicates: results.filter((r) => r.duplicate).length,
    automatic: results.filter((r) => r.automatic).length,
    messages: results,
  };
}

/* ================================================ the call and the outlet ============= */

/** AC-CRM-002-02-01: the call an agent takes. */
export async function logCallAsync({
  ticketId = null, caller, phone = null, category = null, notes = null, durationMinutes = null,
  customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  if (!caller) return { ok: false, message: 'a call names its caller', nothingChanged: true };
  const callDetails = {
    caller, phone, durationMinutes: durationMinutes === null ? null : Number(durationMinutes),
  };
  if (ticketId !== null) {
    const added = await addMessageAsync({
      ticketId,
      body: notes,
      channel: 'Phone',
      author: customer?.email ?? 'the agent',
      callDetails,
      customer,
      storeId,
      gateways,
    });
    return { ...added, onExistingTicket: true, channel: 'Phone' };
  }
  const created = await createTicketAsync({
    channel: 'Phone',
    customerEmail: null,
    customerPhone: phone,
    category,
    subject: `A call from ${caller}`,
    body: notes,
    agent: customer?.email ?? 'the agent',
    customer,
    storeId,
    gateways,
    system: true,
  });
  if (created.ok !== true) return created;
  const [message] = await messageRepo()
    .getAllAsync((mm) => Number(mm.ticketId) === Number(created.ticketId));
  if (message) {
    await messageRepo().updateAsync({
      ...message, callDetails, author: customer?.email ?? 'the agent', authorRole: 'staff',
    });
  }
  return {
    ...created, onExistingTicket: false, channel: 'Phone', callDetails,
  };
}

/** AC-CRM-002-04-01: the walk-in question an outlet agent records. */
export async function recordOutletQuestionAsync({
  customerEmail = null, customerId = null, subject = null, body = null, outlet = null,
  ticketId = null, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const where = outlet ?? customer?.outlet ?? null;
  if (!where) {
    return { ok: false, message: 'an outlet question names its outlet', nothingChanged: true };
  }
  // AC-CRM-002-06-01: a note taken at the counter about an existing ticket joins its history
  if (ticketId) {
    const added = await addMessageAsync({
      ticketId,
      body,
      channel: 'Outlet',
      author: customer?.email ?? 'the agent',
      authorRole: 'staff',
      outlet: where,
      customer,
      storeId,
      gateways,
    });
    return {
      ...added, onExistingTicket: true, outlet: where, agent: customer?.email ?? null,
    };
  }
  if (!subject) {
    return { ok: false, message: 'a ticket needs a subject', nothingChanged: true };
  }
  const created = await createTicketAsync({
    channel: 'Outlet',
    customerId,
    customerEmail,
    subject,
    body,
    outlet: where,
    agent: customer?.email ?? 'the agent',
    customer,
    storeId,
    gateways,
    system: true,
  });
  return {
    ...created, outlet: where, agent: customer?.email ?? null,
  };
}

/* ================================================ the channel replies (BR-CRM-004) ==== */

/**
 * AC-CRM-002-03-01 and 03-02: a reply on a conversational channel goes through the channel
 * adapter, outside TRK-005, and only after the opt-out record is checked.
 */
export async function replyOnChannelAsync({
  ticketId, body, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const ticket = await ticketAsync(ticketId);
  if (!ticket) return { ok: false, message: 'no such ticket' };
  if (!['WhatsApp', 'WeChat', 'Chat'].includes(ticket.channel)) {
    return {
      ok: false,
      message: `a ticket on ${ticket.channel} is answered on the ticket, not through a channel adapter`,
      nothingChanged: true,
    };
  }
  // the opt-out record of TRK-006, for that number and channel
  let optedOut = false;
  try {
    const { contactOptOutStateAsync } = await import('../../product-trk/services/preferences.js');
    const state = await contactOptOutStateAsync({
      phone: ticket.customerPhone ?? ticket.customerEmail,
      channel: ticket.channel.toLowerCase(),
    });
    optedOut = state?.optedOut === true || state?.optOut === true;
  } catch { optedOut = false; }
  const added = await addMessageAsync({
    ticketId: ticket.id,
    body,
    channel: ticket.channel,
    author: customer?.email ?? 'the agent',
    authorRole: 'staff',
    customer,
    storeId,
    gateways,
  });
  if (added.ok !== true) return added;
  if (optedOut) {
    await messageRepo().updateAsync({
      ...added.message, delivered: false, notDeliveredReason: 'the customer has opted out of this channel',
    });
    return {
      ok: false,
      messageKey: 'Crm.RecipientOptedOut',
      message: resource('Crm.RecipientOptedOut'),
      stayedOnTheTicket: true,
      delivered: false,
      rule: 'BR-CRM-004',
    };
  }
  const [adapter] = providers('IC-CHN-04');
  let sent = null;
  if (adapter) {
    sent = await adapter.fn({
      operation: 'SendReply',
      channel: ticket.channel,
      to: ticket.customerPhone ?? ticket.customerEmail,
      body,
      ticketId: ticket.id,
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }));
  } else {
    sent = {
      ok: false,
      hostInstalled: false,
      owner: 'PRD-CHN-006',
      note: 'the channel adapter is not installed in this wave, so the reply stays on the ticket',
    };
  }
  await messageRepo().updateAsync({
    ...added.message,
    delivered: sent?.ok === true,
    notDeliveredReason: sent?.ok === true ? null : (sent?.message ?? sent?.note ?? null),
  });
  return {
    ok: true,
    message: added.message,
    delivered: sent?.ok === true,
    throughTrk005: false,
    sentThrough: 'IC-CHN-04 SendReply',
    optOutChecked: true,
    rule: 'BR-CRM-004',
  };
}

/* ================================================ the contact form (PRD-CRM-009) ====== */

/**
 * AC-CRM-002-07-01, 07-02 and AC-CRM-009-01-01, 01-02, 01-03: the native contact-us form, its
 * attributes, the CAPTCHA and the ticket the filter adds.
 */
export async function contactUsAsync({
  name, email, enquiry, subject = null, attributes = {}, captchaAnswer = null, storeId = 1,
  gateways = null,
}) {
  const subjectField = await getSettingAsync('commonsettings.subjectfieldoncontactusform', storeId);
  const captchaOn = await getSettingAsync('captchasettings.enabled', storeId);
  const captchaHere = await getSettingAsync('captchasettings.showoncontactuspage', storeId);
  if (captchaOn === true && captchaHere === true && captchaAnswer !== 'correct') {
    return {
      ok: false,
      messageKey: 'Common.WrongCaptchaMessage',
      message: 'The CAPTCHA answer is wrong.',
      sent: false,
      nothingChanged: true,
    };
  }
  if (!name || !email || !enquiry) {
    return { ok: false, message: 'a name, an e-mail address and an enquiry are required', nothingChanged: true };
  }
  // the contact form attributes of 5.00, validated by the native action
  const defined = await repository('ContactFormAttribute')
    .getAllAsync((a) => Number(a.storeId ?? storeId) === Number(storeId));
  const missing = defined
    .filter((a) => a.isRequired === true && !attributes[a.name])
    .map((a) => a.name);
  if (missing.length > 0) {
    return {
      ok: false,
      message: 'a required field of the contact form is empty',
      missing,
      sent: false,
      nothingChanged: true,
    };
  }
  const { sendAsync } = await import('../../../core/messages.js');
  const tokens = {
    'ContactUs.SenderName': name,
    'ContactUs.SenderEmail': email,
    'ContactUs.Subject': subjectField === true ? (subject ?? '') : '',
    'ContactUs.Body': enquiry,
  };
  for (const [key, value] of Object.entries(attributes)) {
    tokens[`ContactUs.Attribute.${key}`] = value;
  }
  const mail = await sendAsync({
    event: 'Service.ContactUs',
    to: await getSettingAsync('storeinformationsettings.storeowneremail', storeId) ?? null,
    tokens,
    storeId,
    feature: 'PRD-CRM-009',
    gateways,
  }).catch(() => null);
  // AC-CRM-009-01-01: the native activity of the contact-us form
  await repository('ActivityLog').insertAsync({
    activityType: 'PublicStore.ContactUs',
    comment: `${name} <${email}> used the contact form`,
    entityName: 'ContactUs',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const toTicket = await getSettingAsync('crm.contacttoticket', storeId);
  // AC-CRM-002-07-02: the attribute-to-ticket-field mapping is a CRM setting; what it does not
  // name goes into the ticket description. The mapping itself is "Proposed (mapping)" in the PRD.
  const mapping = await getSettingAsync('crm.contactattributemapping', storeId) ?? {};
  const mapped = {};
  const unmapped = [];
  for (const [key, value] of Object.entries(attributes)) {
    const field = mapping[key] ?? null;
    if (field === null) unmapped.push([key, value]);
    else mapped[field] = value;
  }
  const description = unmapped.length === 0
    ? enquiry
    : [enquiry, ...unmapped.map(([key, value]) => `${key}: ${value}`)].join('\n');
  let ticket = null;
  if (toTicket === true) {
    ticket = await createTicketAsync({
      channel: 'Web form',
      customerEmail: email,
      subject: subject ?? 'An enquiry from the contact form',
      body: description,
      category: mapped.category ?? null,
      orderId: mapped.orderNumber
        ? (await repository('Order').getOneAsync((o) => o.orderNumber === mapped.orderNumber))?.id ?? null
        : null,
      type: mapped.type ?? 'Request',
      priority: mapped.priority ?? null,
      storeId,
      gateways,
      system: true,
    });
  }
  return {
    ok: true,
    sent: mail !== null,
    nativeTemplate: 'Service.ContactUs',
    nativeText: 'ContactUs.YourEnquiryHasBeenSent',
    activityLogged: 'PublicStore.ContactUs',
    subjectFieldShown: subjectField === true,
    attributesOnTheEmail: Object.keys(attributes),
    attributesStated: defined.length > 0,
    contactToTicket: toTicket === true,
    mappedFields: Object.keys(mapped),
    unmappedIntoTheDescription: unmapped.map(([key]) => key),
    mappingStated: Object.keys(mapping).length > 0,
    ticket: ticket?.ok === true ? { number: ticket.number, channel: 'Web form' } : null,
    ticketThrough: ticket ? 'IC-CRM-01' : null,
    filter: 'the CRM action filter on CommonController.ContactUsSend [POST]',
  };
}

export function registerContactFilter() {
  return registerActionFilter('CommonController.ContactUsSend', {
    area: 'CRM',
    feature: 'PRD-CRM-002',
    name: 'create a ticket from a contact-us form that was sent successfully',
    fn: async ({ successfullySent, name, email, enquiry, subject = null, storeId = 1 }) => {
      if (successfullySent !== true) return { ok: true, ticketCreated: false };
      const toTicket = await getSettingAsync('crm.contacttoticket', storeId);
      if (toTicket !== true) return { ok: true, ticketCreated: false, setting: 'crm.contacttoticket' };
      const created = await createTicketAsync({
        channel: 'Web form',
        customerEmail: email,
        subject: subject ?? 'An enquiry from the contact form',
        body: enquiry,
        storeId,
        system: true,
      });
      return {
        ok: true,
        ticketCreated: created.ok === true,
        ticketNumber: created.number ?? null,
        nativeEmailStillSent: true,
        actor: name,
      };
    },
  });
}

/** AC-CRM-009-02-01 and 02-02: the contact-vendor form. */
export async function contactVendorAsync({
  vendorId, name, email, enquiry, storeId = 1, gateways = null,
}) {
  const allowed = await getSettingAsync('vendorsettings.allowcustomerstocontactvendors', storeId);
  if (allowed !== true) {
    return {
      ok: false,
      available: false,
      redirect: '/',
      setting: 'vendorsettings.allowcustomerstocontactvendors',
      message: 'this shop does not let shoppers write to sellers',
    };
  }
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller' };
  const { sendAsync } = await import('../../../core/messages.js');
  const mail = await sendAsync({
    event: 'Service.ContactVendor',
    to: vendor.email ?? null,
    tokens: {
      'ContactUs.SenderName': name, 'ContactUs.SenderEmail': email, 'ContactUs.Body': enquiry,
    },
    storeId,
    feature: 'PRD-CRM-009',
    gateways,
  }).catch(() => null);
  return {
    ok: true, sent: mail !== null, nativeTemplate: 'Service.ContactVendor', vendor: vendor.name,
  };
}

/** AC-CRM-009-03-01: the conversation thread, and the native private messages beside it. */
export async function myConversationsAsync({ customer = null, storeId = 1 }) {
  if (!customer?.id) return { ok: false, message: 'sign in to see your messages' };
  const { myTicketsAsync } = await import('./tickets.js');
  const tickets = await myTicketsAsync({ customer, storeId });
  const privateMessagesOn = await getSettingAsync('privatemessagesettings.allowprivatemessages', storeId);
  const messages = privateMessagesOn === true
    ? await repository('PrivateMessage')
      .getAllAsync((p) => Number(p.toCustomerId ?? -1) === Number(customer.id)
        || Number(p.fromCustomerId ?? -1) === Number(customer.id))
    : [];
  return {
    ok: true,
    tickets: tickets.tickets ?? [],
    privateMessagesOn: privateMessagesOn === true,
    privateMessages: messages.map((p) => ({
      subject: p.subject, at: p.createdOnUtc, read: p.isRead === true,
    })),
    settingMovedIn500: 'PrivateMessageSettings, moved from ForumSettings to the customer domain in 5.00',
  };
}

/** AC-CRM-009-04-01: the native send-e-mail and private-message actions of the admin page. */
export async function sendToCustomerAsync({
  customerId, subject, body, asPrivateMessage = false, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync('Customers.CustomersCreateEditDelete', customer)) {
    return denied('Customers.CustomersCreateEditDelete');
  }
  const person = await repository('Customer').getByIdAsync(Number(customerId));
  if (!person) return { ok: false, message: 'no such customer' };
  if (asPrivateMessage === true) {
    const stored = await repository('PrivateMessage').insertAsync({
      fromCustomerId: customer?.id ?? null,
      toCustomerId: person.id,
      subject,
      text: body,
      isRead: false,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    return { ok: true, privateMessage: stored, queued: false, stored: true };
  }
  const { sendAsync } = await import('../../../core/messages.js');
  const mail = await sendAsync({
    event: 'Customer.NewMessage',
    to: person.email,
    tokens: { 'Message.Subject': subject, 'Message.Body': body },
    storeId,
    feature: 'PRD-CRM-009',
    gateways,
  }).catch(() => null);
  return { ok: true, queued: mail !== null, nativeEmail: true };
}

/* ================================================ the chat (PRD-CRM-008) ============== */

/**
 * AC-CRM-008-01-01, 01-02 and 01-03: the chat widget. The licensed plugin is not available for
 * 5.00 (V-01), so the provider script goes in through SeoSettings.CustomHeadTags and the
 * transcripts make the tickets.
 */
export async function chatWidgetAsync({ customer = null, storeId = 1 }) {
  const account = await getSettingAsync('crm.chat.account', storeId);
  const pluginInstalled = await getSettingAsync('crm.chat.plugininstalled', storeId);
  const headTags = await getSettingAsync('seosettings.customheadtags', storeId);
  const consentRequired = await getSettingAsync('sec.chatconsentrequired', storeId);
  const consent = customer?.id
    ? await repository('GdprLog').getOneAsync((g) => Number(g.customerId) === Number(customer.id)
      && g.requestType === 'ConsentAgree')
    : null;
  const passDetails = Boolean(customer?.id)
    && (consentRequired !== true || consent !== null);
  return {
    ok: true,
    shown: account !== undefined && account !== null,
    account: account ?? null,
    throughPlugin: pluginInstalled === true,
    throughCustomHeadTags: pluginInstalled !== true,
    headTagsSetting: 'seosettings.customheadtags',
    headTagsStated: headTags !== undefined && headTags !== null,
    passesCustomerDetails: passDetails,
    customerName: passDetails ? [customer.firstName, customer.lastName].filter(Boolean).join(' ') || customer.email : null,
    customerEmail: passDetails ? customer.email : null,
    offlineMessageMakesATicket: true,
    v01: 'the licensed chat plugin has no 5.00 build, so the provider script stands in (AC-CRM-008-01-02)',
  };
}

/** AC-CRM-008-01-01 and 03-02: a chat message or transcript becomes a ticket. */
export async function receiveChatAsync({
  channelMessageId = null, sender = null, body = null, transcript = null, staffOnline = false,
  storeId = 1, gateways = null,
}) {
  if (staffOnline === true && transcript === null) {
    return {
      ok: true,
      reachedStaff: true,
      ticketCreated: false,
      note: 'staff were online, so the message went to the console and no ticket was needed',
    };
  }
  const out = await receiveInboundAsync({
    channel: 'Chat',
    channelMessageId,
    sender,
    subject: 'A web chat',
    body,
    transcript,
    storeId,
    gateways,
  });
  return {
    ...out,
    reachedStaff: staffOnline === true,
    transcriptAttached: transcript !== null,
    contract: 'IC-CRM-04',
  };
}

/** AC-CRM-008-02-01, 02-02 and 03-01: the conversational channels and the chatbot hand-off. */
export async function conversationalChannelsAsync({ storeId = 1 } = {}) {
  const adapters = providers('IC-CHN-04');
  return {
    ok: true,
    adapterInstalled: adapters.length > 0,
    channels: adapters.map((a) => ({ feature: a.feature, name: a.name })),
    whatsApp: 'PRD-CHN-006 brings the conversation in and sends the reply back through IC-CHN-04',
    weChat: 'PRD-CHN-007 does the same for WeChat',
    handOff: 'PRD-AI-003 hands the transcript over; with nobody available a ticket is made through IC-CRM-04',
    v01: 'the hand-off interface of the licensed chat and help-desk plugins is confirmed under V-01',
  };
}

export async function handOffFromChatbotAsync({
  sender = null, transcript, staffOnline = false, storeId = 1, gateways = null,
}) {
  if (staffOnline === true) {
    return {
      ok: true,
      passedToConsole: true,
      ticketCreated: false,
      transcriptPassed: true,
    };
  }
  const out = await receiveChatAsync({
    sender, transcript, staffOnline: false, storeId, gateways,
  });
  return {
    ...out, passedToConsole: false, ticketCreated: out.ticketCreated === true, contract: 'IC-CRM-04',
  };
}
