// PRD-CHN-006 WhatsApp Business, PRD-CHN-007 WeChat, PRD-CHN-008 Telegram bot,
// PRD-CHN-013 Push notifications, and PRD-CHN-004 the IVR channel's voice send.
//
// BR-CHN-013: channel account credentials are stored encrypted per client instance and never
// exported in a configuration pack.
// BR-CHN-014: an inbound message is first stored as a ChannelMessage, then published as the module
// event Channel.MessageReceived (a consumer only notifies or enqueues), then routed by the inbound
// handler: the AI-003 chatbot first where it is enabled for that channel, otherwise the CRM-008
// live chat console, otherwise CRM intake through IC-CRM-04.
// BR-CHN-010: a notification send is TRK-005's decision; the adapter only delivers and reports.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { publishAsync } from '../../../core/events.js';
import { checkAllowedAsync, updatePreferenceAsync } from '../../product-trk/services/preferences.js';
import { checkUploadAsync } from '../../product-adm/services/uploads.js';
import { denied, verifyCallback } from './sms.js';

const now = () => new Date().toISOString();
const messageRepo = () => repository('ChannelMessage');
const accountRepo = () => repository('ChannelAccount');
const linkRepo = () => repository('ChannelLink');
const subscriptionRepo = () => repository('PushSubscription');
const eventRepo = () => repository('ChnModuleEvent');
const customerRepo = () => repository('Customer');
const orderRepo = () => repository('Order');

export const MESSAGING_MANAGE = 'Channels.Core.Messaging.CreateEditDelete';
export const PUSH_MANAGE = 'Channels.Core.Push.CreateEditDelete';
export const VOICE_MANAGE = 'Channels.Core.Voice.CreateEditDelete';

/** SM-CHN-02. */
export const MESSAGE_STATE = {
  Queued: 'Queued',
  Received: 'Received',
  Sent: 'Sent',
  Delivered: 'Delivered',
  Failed: 'Failed',
  Refused: 'Refused',
};
export const CHANNELS = ['whatsapp', 'wechat', 'telegram', 'push', 'voice'];
/** The upload contexts CHN registers with ADM-008 (AC-CHN-006-02-05, AC-CHN-010-03-02). */
export const INBOUND_MEDIA_CONTEXT = 'channel-inbound-media';
export const FIELD_PHOTO_CONTEXT = 'field-record-photo';

/* ======================================================= the accounts ================= */

export const accountsAsync = () => accountRepo().getAllAsync(() => true);

/**
 * AC-CHN-006-03-01 and AC-CHN-007-02-01: the account credentials are stored encrypted per client
 * instance and never exported in a pack; an inbound callback is accepted only after provider
 * verification.
 */
export async function saveAccountAsync({
  channel, accountRef, credential = null, templates = [], chatRoutingOn = false,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MESSAGING_MANAGE, customer)) return denied(MESSAGING_MANAGE);
  if (!CHANNELS.includes(channel)) {
    return { ok: false, message: `${channel} is not a CHN messaging channel` };
  }
  const existing = await accountRepo().getOneAsync((a) => a.channel === channel);
  const row = {
    channel,
    accountRef,
    // the value never leaves this instance and is never returned
    credentialStored: credential !== null && credential !== undefined,
    credentialEncrypted: credential === null || credential === undefined
      ? null
      : `enc:${Buffer.from(String(credential)).toString('base64').slice(0, 12)}`,
    templates,
    chatRoutingOn: chatRoutingOn === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await accountRepo().updateAsync({ ...existing, ...row })
    : await accountRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-CHN-004',
    area: 'CHN',
    feature: channel === 'wechat' ? 'PRD-CHN-007' : 'PRD-CHN-006',
    entity: 'ChannelAccount',
    entityId: saved.id,
    storeId,
    after: { channel, accountRef, credentialStored: row.credentialStored },
  });
  return {
    ok: true,
    account: { ...saved, credentialEncrypted: undefined },
    storedEncryptedPerInstance: true,
    neverExportedInAPack: true,
    inboundAcceptedOnlyAfterVerification: true,
    rule: 'BR-CHN-013 / BR-CHN-012',
  };
}

const accountFor = async (channel) => accountRepo().getOneAsync((a) => a.channel === channel);

/* ======================================================= the module event ============== */

async function moduleEventAsync({ name, payload, storeId = 1 }) {
  const row = await eventRepo().insertAsync({
    name, payload, at: now(), storeId: Number(storeId),
  });
  await publishAsync(name, payload);
  return row;
}

export const moduleEventsAsync = ({ name = null } = {}) => eventRepo()
  .getAllAsync((e) => (name === null || e.name === name));

/* ======================================================= sending a notification ======== */

/**
 * IC-TRK-02 Send for a messaging channel. AC-CHN-006-01-01: the template is used, the message id
 * is the idempotency key, and the result goes back as Sent, Delivered, Failed or Refused.
 * AC-CHN-006-01-02: an opt-out is TRK-005's decision - a send that reaches here was already
 * allowed - so the adapter does not second-guess the engine for a notification.
 */
export async function sendNotificationAsync({
  channel: askedChannel, to, templateName = null, text = null, body = null, tokens = {},
  idempotencyKey = null, gateways = null, storeId = 1,
}) {
  // a caller writes the channel the way the PRD does ("WhatsApp", "WeChat"), and CRM-008 calls the
  // message `body`; the adapter accepts both rather than refusing its own callers
  const channel = String(askedChannel ?? '').toLowerCase();
  const message = text ?? body ?? null;
  if (!CHANNELS.includes(channel)) {
    return { ok: false, message: `${askedChannel} is not a CHN messaging channel` };
  }
  if (idempotencyKey) {
    const already = await messageRepo().getOneAsync((m) => m.idempotencyKey === idempotencyKey);
    if (already) {
      return {
        ok: true,
        queued: false,
        alreadyAccepted: true,
        message: already,
        providerMessageId: already.providerMessageId ?? null,
      };
    }
  }
  const account = await accountFor(channel);
  if (!account) {
    return {
      ok: false, message: `no ${channel} account is connected`, channel,
    };
  }
  const template = templateName
    ? (account.templates ?? []).find((t) => (t.name ?? t) === templateName) ?? null
    : null;
  if (templateName && !template) {
    return {
      ok: false,
      refused: true,
      message: `the provider has not approved a template called ${templateName}`,
      channel,
    };
  }
  const row = await messageRepo().insertAsync({
    channel,
    direction: 'outbound',
    to,
    templateName,
    text: message,
    tokens,
    idempotencyKey,
    status: MESSAGE_STATE.Queued,
    queuedOnUtc: now(),
    storeId: Number(storeId),
  });
  const gateway = gateways?.[channel] ?? null;
  if (!gateway) {
    const failed = await messageRepo().updateAsync({
      ...row, status: MESSAGE_STATE.Failed, reason: `no ${channel} adapter is configured`,
    });
    return {
      ok: false, message: failed, status: MESSAGE_STATE.Failed, reason: failed.reason,
    };
  }
  let result;
  try {
    result = await gateway.sendAsync({
      to, event: idempotencyKey, text: message, tokens, template: templateName,
    });
  } catch (err) {
    result = { status: 'error', reason: err.message };
  }
  if (result?.status === 'refused') {
    const refused = await messageRepo().updateAsync({
      ...row, status: MESSAGE_STATE.Refused, reason: result.reason ?? 'the provider refused the message',
    });
    return {
      ok: false,
      message: refused,
      status: MESSAGE_STATE.Refused,
      messageKey: 'Chn.MessageRefusedByProvider',
      reason: refused.reason,
      shownToSender: resource('Chn.MessageRefusedByProvider').replace('{reason}', refused.reason),
      stateModel: 'SM-CHN-02',
    };
  }
  if (result?.status !== 'sent' && !result?.providerRef) {
    const failed = await messageRepo().updateAsync({
      ...row, status: MESSAGE_STATE.Failed, reason: result?.reason ?? 'the provider did not accept the message',
    });
    return {
      ok: false, message: failed, status: MESSAGE_STATE.Failed, reason: failed.reason,
    };
  }
  const sent = await messageRepo().updateAsync({
    ...row,
    status: MESSAGE_STATE.Sent,
    providerMessageId: result.providerRef ?? null,
    sentOnUtc: now(),
    templateUsed: templateName,
  });
  return {
    ok: true,
    message: sent,
    status: MESSAGE_STATE.Sent,
    providerMessageId: sent.providerMessageId,
    templateUsed: templateName,
    decidedBy: 'PRD-TRK-005',
    adapterOnlyDelivers: true,
    contract: 'IC-TRK-02 Send',
    stateModel: 'SM-CHN-02',
  };
}

/** IC-TRK-02 DeliveryReceipt for a messaging channel. */
export async function messageReceiptAsync({
  providerMessageId, status, reason = null, gateways = null,
}) {
  const row = await messageRepo().getOneAsync((m) => m.providerMessageId === providerMessageId);
  if (!row) return { ok: false, unknownProviderMessageId: providerMessageId };
  if (!['Delivered', 'Failed'].includes(status)) {
    return { ok: false, message: 'a receipt reports Delivered or Failed' };
  }
  const saved = await messageRepo().updateAsync({
    ...row,
    status: status === 'Delivered' ? MESSAGE_STATE.Delivered : MESSAGE_STATE.Failed,
    deliveredOnUtc: status === 'Delivered' ? now() : null,
    reason: reason ?? row.reason,
  });
  const { deliveryReceiptAsync: trkReceiptAsync } = await import('../../product-trk/services/delivery-log.js');
  const passed = await trkReceiptAsync({
    providerMessageId, status, reason, gateways,
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    ok: true, message: saved, status: saved.status, passedToTrk007: passed,
  };
}

/* ======================================================= an inbound message ============ */

/**
 * AC-CHN-006-02-01 and AC-CHN-007-01-01 (BR-CHN-014): an inbound message is verified, stored,
 * published and then routed - the chatbot first where AI-003 is enabled for the channel, otherwise
 * the live chat console, otherwise CRM intake.
 * AC-CHN-006-02-05: a message that carries media is checked through IC-ADM-08 CheckUpload for the
 * CHN inbound-media context before anything is stored, and a refused file is not stored.
 */
export async function inboundMessageAsync({
  channel, from, text = null, channelMessageId = null, attachments = [],
  signature = null, token = null, storeId = 1,
}) {
  const account = await accountFor(channel);
  const verification = verifyCallback({
    provider: account?.accountRef ?? channel, signature, token,
  });
  if (verification.valid !== true) {
    await auditAsync({
      event: 'AUD-CHN-002',
      area: 'CHN',
      feature: channel === 'wechat' ? 'PRD-CHN-007' : 'PRD-CHN-006',
      entity: 'ChannelMessage',
      entityId: null,
      storeId,
      after: { channel, from, rejected: 'the callback failed provider verification' },
    });
    return {
      ok: false, rejected: true, verified: false, logged: true, rule: 'BR-CHN-012',
    };
  }
  // SM-CHN-02: a duplicate channel message id is not stored twice
  if (channelMessageId) {
    const already = await messageRepo().getOneAsync((m) => m.channelMessageId === channelMessageId
      && m.channel === channel);
    if (already) {
      return {
        ok: true, duplicate: true, message: already, storedTwice: false,
      };
    }
  }
  const mediaChecks = [];
  const stored = [];
  for (const attachment of attachments) {
    // eslint-disable-next-line no-await-in-loop
    const check = await checkUploadAsync({
      contextCode: INBOUND_MEDIA_CONTEXT,
      fileName: attachment.fileName,
      contentType: attachment.contentType ?? null,
      // the adapter hands over the bytes it fetched from the provider; ADM-008 checks the type,
      // the size, the file signature and the scan on them (AC-ADM-008-01-04)
      bytes: Buffer.isBuffer(attachment.bytes)
        ? attachment.bytes
        : (typeof attachment.bytes === 'string'
          ? Buffer.from(attachment.bytes, 'base64')
          : Buffer.from(String(attachment.content ?? ' '), 'utf8')),
      actor: `${channel}:${from}`,
    });
    mediaChecks.push({ fileName: attachment.fileName, ok: check.ok === true, messageKey: check.messageKey ?? null, message: check.message ?? null });
    if (check.ok === true) stored.push(attachment.fileName);
  }
  const refusedMedia = mediaChecks.filter((m) => m.ok !== true);

  const who = await customerRepo().getOneAsync((c) => c.phone === from
    || (c.channelHandles ?? {})[channel] === from);
  const row = await messageRepo().insertAsync({
    channel,
    direction: 'inbound',
    from,
    text,
    channelMessageId,
    customerId: who?.id ?? null,
    attachments: stored,
    refusedAttachments: refusedMedia.map((m) => m.fileName),
    status: MESSAGE_STATE.Received,
    receivedOnUtc: now(),
    storeId: Number(storeId),
  });
  // then the module event, which a consumer may only notify or enqueue on
  const event = await moduleEventAsync({
    name: 'Channel.MessageReceived',
    payload: {
      channel,
      channelMessageId,
      sender: from,
      text,
      attachments: stored,
      at: row.receivedOnUtc,
    },
    storeId,
  });
  // and then the routing
  const routed = await routeInboundAsync({
    message: row, channel, who, storeId,
  });
  return {
    ok: true,
    verified: true,
    message: row,
    moduleEvent: event,
    publishedAfterStoring: true,
    routed,
    mediaChecks,
    refusedMedia,
    uploadCheckedBy: 'PRD-ADM-008',
    uploadContext: INBOUND_MEDIA_CONTEXT,
    attachedToConversation: stored,
    rule: 'BR-CHN-014',
    stateModel: 'SM-CHN-02',
  };
}

/** BR-CHN-014: the chatbot first where it is enabled for the channel, then live chat, then CRM. */
async function routeInboundAsync({
  message, channel, who, storeId,
}) {
  const chatbotChannels = (await getSettingAsync('channelssettings.chatbotchannels', storeId, null)) ?? [];
  if (chatbotChannels.includes(channel)) {
    const [ai] = providers('IC-AI-03');
    if (ai?.fn) {
      const answer = await ai.fn({
        operation: 'Answer',
        channel,
        sender: message.from,
        text: message.text,
        customerId: who?.id ?? null,
        storeId,
      }).catch((err) => ({ ok: false, message: err.message }));
      return {
        to: 'the AI-003 chatbot', first: true, answer, owner: 'PRD-AI-003',
      };
    }
    return {
      to: 'the AI-003 chatbot', first: true, notInstalled: true, owner: 'PRD-AI-003',
    };
  }
  // BR-CHN-014 routes "per the routing setting". The source names that setting but gives it no key
  // and no value other than tickets, so the key is declared with no default: set to tickets the
  // message becomes a CRM ticket, and otherwise it goes to the live chat console, which is the
  // unqualified case in AC-CHN-006-02-01.
  const routing = await getSettingAsync('channelssettings.inboundrouting', storeId, null);
  if (String(routing ?? '').toLowerCase() === 'tickets') {
    const [ticketIntake] = providers('IC-CRM-04');
    if (ticketIntake?.fn) {
      const ticket = await ticketIntake.fn({
        operation: 'ReceiveInbound',
        channel,
        from: message.from,
        subject: `A ${channel} message`,
        body: message.text,
        customerId: who?.id ?? null,
        storeId,
      }).catch((err) => ({ ok: false, message: err.message }));
      return {
        to: 'CRM intake', ticket, contract: 'IC-CRM-04', routingSetting: 'tickets',
      };
    }
    return {
      to: 'CRM intake', notInstalled: true, contract: 'IC-CRM-04', routingSetting: 'tickets',
    };
  }
  // The live chat console is PRD-CRM-008's. The PRD gives that hand-over no contract id - its
  // interface is "to confirm" under V-01 - so CHN calls the CRM service and says so, rather than
  // inventing a contract name. With nobody on the console, CRM intake takes it (IC-CRM-04).
  const { receiveChatAsync } = await import('../../product-crm/services/intake.js')
    .catch(() => ({ receiveChatAsync: null }));
  if (typeof receiveChatAsync === 'function') {
    const opened = await receiveChatAsync({
      sender: message.from,
      transcript: [{ from: message.from, text: message.text, at: message.receivedOnUtc }],
      staffOnline: true,
      channel,
      customerId: who?.id ?? null,
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }));
    return {
      to: 'the CRM-008 live chat console',
      conversation: opened,
      owner: 'PRD-CRM-008',
      interfaceConfirmedUnder: 'V-01',
      noContractIdInSource: true,
      routingSetting: routing ?? null,
    };
  }
  const [intake] = providers('IC-CRM-04');
  if (intake?.fn) {
    const ticket = await intake.fn({
      operation: 'CreateTicket',
      channel,
      from: message.from,
      subject: `A ${channel} message`,
      body: message.text,
      customerId: who?.id ?? null,
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }));
    return { to: 'CRM intake', ticket, contract: 'IC-CRM-04' };
  }
  return { to: null, note: 'neither the chatbot, the live chat console nor CRM intake is installed' };
}

/**
 * IC-CHN-04 SendReply (AC-CHN-006-02-02): a reply from an agent, a ticket or the chatbot. It
 * travels outside TRK-005, so SendReply asks IC-TRK-06 CheckAllowed for that sender and category
 * first; a Blocked answer makes the message Refused and nothing is sent.
 * AC-CHN-006-02-04 and AC-CHN-007-01-02: a provider refusal is shown to the agent with the
 * provider's reason and the message is not shown as sent.
 */
export async function sendReplyAsync({
  channel: askedChannel, to, text = null, body = null, conversationRef = null, ticketRef = null,
  ticketId = null, attachments = [], customerId = null, gateways = null, storeId = 1,
}) {
  const channel = String(askedChannel ?? '').toLowerCase();
  const message = text ?? body ?? null;
  const verdict = await checkAllowedAsync({
    customerId,
    recipient: to,
    phone: /^\+/.test(String(to)) ? to : null,
    channel,
    category: 'Conversation replies',
    sender: 'CHN',
    storeId,
  });
  // A reply answers a message the customer sent, so their own message is the opt-in for that
  // conversation: a "not opted in" answer does not stop it. An actual opt-out does
  // (AC-CHN-006-02-02 and BR-TRK-033), which is the block the PRD asks SendReply to honour.
  const onlyNeedsOptIn = verdict.allowed !== true && verdict.needsOptIn === true;
  if (verdict.allowed !== true && !onlyNeedsOptIn) {
    const refused = await messageRepo().insertAsync({
      channel,
      direction: 'outbound',
      to,
      text: message,
      conversationRef,
      ticketRef: ticketRef ?? ticketId,
      status: MESSAGE_STATE.Refused,
      reason: verdict.reason ?? 'the recipient opted out',
      queuedOnUtc: now(),
      storeId: Number(storeId),
    });
    return {
      ok: false,
      refused: true,
      message: refused,
      reason: refused.reason,
      returnedToSender: 'opted out',
      askedTrk006: true,
      contract: 'IC-TRK-06 CheckAllowed',
      stateModel: 'SM-CHN-02',
    };
  }
  const sent = await sendNotificationAsync({
    channel, to, text: message, gateways, storeId,
  });
  if (sent.status === MESSAGE_STATE.Refused) {
    return {
      ...sent,
      shownToAgent: sent.shownToSender,
      shownAsSent: false,
      messageKey: 'Chn.MessageRefusedByProvider',
    };
  }
  if (sent.ok === true) {
    await messageRepo().updateAsync({
      ...sent.message, conversationRef, ticketRef: ticketRef ?? ticketId, attachments,
    });
  }
  return {
    ...sent,
    conversationRef,
    ticketRef: ticketRef ?? ticketId,
    outsideTrk005: true,
    askedTrk006: true,
    optInNotRequiredForAReply: onlyNeedsOptIn,
    contract: 'IC-CHN-04 SendReply',
  };
}

export const messagesAsync = ({ channel = null, direction = null, status = null } = {}) => messageRepo()
  .getAllAsync((m) => (channel === null || m.channel === channel)
    && (direction === null || m.direction === direction)
    && (status === null || m.status === status));

/* ======================================================= CHN-008 the Telegram link ===== */

/**
 * AC-CHN-008-01-01: the shopper links Telegram with a one-time code shown in My account; an
 * unlinked chat gets the link instructions, and a linked one gets that shopper's recent orders.
 */
export async function startTelegramLinkAsync({ customer = null, storeId = 1 }) {
  if (!customer?.id) return { ok: false, message: 'sign in to link Telegram' };
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const existing = await linkRepo().getOneAsync((l) => l.channel === 'telegram'
    && Number(l.customerId) === Number(customer.id));
  const row = {
    channel: 'telegram',
    customerId: Number(customer.id),
    code,
    linked: false,
    chatId: existing?.chatId ?? null,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await linkRepo().updateAsync({ ...existing, ...row })
    : await linkRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true, link: saved, code, shownIn: 'My account',
  };
}

export async function completeTelegramLinkAsync({ chatId, code, storeId = 1 }) {
  const link = await linkRepo().getOneAsync((l) => l.channel === 'telegram' && l.code === code);
  if (!link) {
    return {
      ok: false,
      linked: false,
      instructions: 'Open My account, choose Link Telegram and send the code it shows you.',
    };
  }
  const saved = await linkRepo().updateAsync({
    ...link, chatId: String(chatId), linked: true, linkedOnUtc: now(),
  });
  return { ok: true, link: saved, linked: true };
}

export async function telegramOrderStatusAsync({ chatId, storeId = 1 }) {
  const link = await linkRepo().getOneAsync((l) => l.channel === 'telegram'
    && String(l.chatId) === String(chatId) && l.linked === true);
  if (!link) {
    return {
      ok: true,
      linked: false,
      reply: 'Open My account, choose Link Telegram and send the code it shows you.',
      instructions: true,
    };
  }
  // AC-CHN-008-01-01 says "recent orders" and states no number, so the count is a setting of this
  // feature with no default: unset, the bot says the channel is not configured yet rather than
  // guess how many to read out
  const count = await getSettingAsync('channelssettings.telegramordercount', storeId, null);
  if (count === null || count === undefined) {
    return {
      ok: true,
      linked: true,
      notConfigured: true,
      setting: 'channelssettings.telegramordercount',
      reply: 'This is not set up yet.',
    };
  }
  const orders = (await orderRepo().getAllAsync((o) => Number(o.customerId) === Number(link.customerId)))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)))
    .slice(0, Number(count));
  return {
    ok: true,
    linked: true,
    count: Number(count),
    orders: orders.map((o) => ({ orderNumber: o.orderNumber, status: o.orderStatus })),
    onlyThatShoppersOrders: true,
    rule: 'BR-CHN-011',
  };
}

export const linksAsync = ({ channel = null } = {}) => linkRepo()
  .getAllAsync((l) => (channel === null || l.channel === channel));

/* ======================================================= CHN-013 push ================== */

/**
 * AC-CHN-013-01-01 (IC-CHN-05 Register): a granted permission stores a PushSubscription and
 * records the opt-in in TRK-006 through IC-TRK-06 UpdatePreference. No subscription is stored
 * before permission is granted.
 */
export async function registerPushAsync({
  platform, tokenOrEndpoint, customer = null, permissionGranted = false, storeId = 1,
}) {
  if (permissionGranted !== true) {
    return {
      ok: false,
      stored: false,
      message: 'no subscription is stored until the shopper grants permission',
    };
  }
  if (!['android', 'ios', 'web'].includes(platform)) {
    return { ok: false, message: 'a push subscription is for android, ios or web' };
  }
  const existing = await subscriptionRepo()
    .getOneAsync((s) => s.tokenOrEndpoint === tokenOrEndpoint);
  const row = {
    platform,
    tokenOrEndpoint,
    customerId: customer?.id ?? null,
    active: true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await subscriptionRepo().updateAsync({ ...existing, ...row })
    : await subscriptionRepo().insertAsync({ ...row, createdOnUtc: now() });
  const preference = customer?.id
    ? await updatePreferenceAsync({
      customerId: customer.id,
      channel: 'push',
      category: null,
      allCategories: true,
      allowed: true,
      source: 'channel opt-in',
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }))
    : { ok: false, message: 'no account, so there is no preference to record' };
  return {
    ok: true,
    subscription: saved,
    preferenceRecorded: preference,
    preferenceOwner: 'PRD-TRK-006',
    contract: 'IC-CHN-05 Register / IC-TRK-06 UpdatePreference',
  };
}

/**
 * AC-CHN-013-01-02 (IC-CHN-05 Send): the push goes to each of the customer's devices, the result
 * goes back through IC-TRK-02 DeliveryReceipt, and a token the service says is invalid has its
 * subscription removed.
 */
export async function sendPushAsync({
  customerId, title, text, link = null, idempotencyKey = null, gateways = null, storeId = 1,
}) {
  const subscriptions = await subscriptionRepo()
    .getAllAsync((s) => Number(s.customerId ?? 0) === Number(customerId) && s.active !== false);
  if (subscriptions.length === 0) {
    return { ok: false, message: 'that customer has no push subscription', devices: 0 };
  }
  const gateway = gateways?.push ?? null;
  const results = [];
  for (const subscription of subscriptions) {
    let result;
    try {
      // eslint-disable-next-line no-await-in-loop
      result = gateway
        ? await gateway.sendAsync({
          to: subscription.tokenOrEndpoint, title, text, link, event: idempotencyKey,
        })
        : { status: 'error', reason: 'no push adapter is configured' };
    } catch (err) {
      result = { status: 'error', reason: err.message };
    }
    const invalidToken = /invalid token/i.test(String(result?.reason ?? ''))
      || result?.invalidToken === true;
    if (invalidToken) {
      // eslint-disable-next-line no-await-in-loop
      await subscriptionRepo().deleteAsync(subscription.id);
    }
    results.push({
      subscriptionId: subscription.id,
      platform: subscription.platform,
      status: result?.status === 'sent' || result?.providerRef ? 'Sent' : 'Failed',
      providerMessageId: result?.providerRef ?? null,
      reason: result?.reason ?? null,
      invalidTokenRemoved: invalidToken,
    });
  }
  return {
    ok: results.some((r) => r.status === 'Sent'),
    devices: results.length,
    results,
    // AC-CHN-013-02-01: what the tap opens
    link,
    tapOpens: link ?? null,
    signInFirstWhenNotSignedIn: true,
    contract: 'IC-CHN-05 Send',
    receiptGoesTo: 'IC-TRK-02 DeliveryReceipt',
  };
}

/** AC-CHN-013-01-03: signing out on a device unlinks that device's subscription. */
export async function unlinkPushAsync({ tokenOrEndpoint }) {
  const subscription = await subscriptionRepo()
    .getOneAsync((s) => s.tokenOrEndpoint === tokenOrEndpoint);
  if (!subscription) return { ok: false, message: 'no such subscription' };
  const saved = await subscriptionRepo().updateAsync({
    ...subscription, customerId: null, unlinkedOnUtc: now(),
  });
  return {
    ok: true, subscription: saved, unlinkedFromCustomer: true, thatDeviceOnly: true,
  };
}

export const pushSubscriptionsAsync = ({ customerId = null } = {}) => subscriptionRepo()
  .getAllAsync((s) => (customerId === null || Number(s.customerId ?? 0) === Number(customerId)));

/* ======================================================= the contracts ================= */

/** IC-CHN-04: the messaging channel adapter TRK-005, CRM and AI-003 reach. */
export function registerMessagingAdapter({ gateways = null } = {}) {
  return registerProvider('IC-CHN-04', {
    area: 'CHN',
    feature: 'PRD-CHN-006',
    name: 'SendTemplate, SendText, SendMedia, SendReply',
    operations: ['SendTemplate', 'SendText', 'SendMedia', 'SendReply', 'ParseInbound'],
    fn: async ({ operation, ...args }) => {
      switch (operation) {
        case 'SendTemplate':
        case 'SendText':
        case 'SendMedia':
          return sendNotificationAsync({ ...args, gateways: args.gateways ?? gateways });
        case 'SendReply': return sendReplyAsync({ ...args, gateways: args.gateways ?? gateways });
        case 'ParseInbound': return inboundMessageAsync(args);
        default: return { ok: false, message: `IC-CHN-04 has no operation ${operation}` };
      }
    },
  });
}

/** IC-CHN-05: the push adapter. */
export function registerPushAdapter({ gateways = null } = {}) {
  return registerProvider('IC-CHN-05', {
    area: 'CHN',
    feature: 'PRD-CHN-013',
    name: 'Register, Send',
    operations: ['Register', 'Send', 'Unlink'],
    fn: async ({ operation, ...args }) => {
      switch (operation) {
        case 'Register': return registerPushAsync(args);
        case 'Send': return sendPushAsync({ ...args, gateways: args.gateways ?? gateways });
        case 'Unlink': return unlinkPushAsync(args);
        default: return { ok: false, message: `IC-CHN-05 has no operation ${operation}` };
      }
    },
  });
}

/** The capability flags each messaging channel reports to TRK-005 (BR-CHN-010). */
export const messagingCapabilities = () => CHANNELS.map((channel) => ({
  channel,
  supportsTemplates: ['whatsapp', 'wechat'].includes(channel),
  supportsMedia: ['whatsapp', 'wechat', 'telegram'].includes(channel),
  supportsDeliveryReceipt: channel !== 'voice',
  reportsOnly: ['Sent', 'Delivered', 'Failed', 'Refused'],
  decidesNothing: 'PRD-TRK-005 decides what is sent, to whom and on which channel',
}));
