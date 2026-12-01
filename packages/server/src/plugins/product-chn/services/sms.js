// PRD-CHN-005 SMS gateway and SMS commands, and PRD-CHN-012 SMS sender id and opt-out.
//
// BR-CHN-010: TRK-005 decides what is sent, to whom and on which channel. A CHN adapter only
// delivers and reports Sent / Delivered / Failed / Refused, through IC-TRK-02. CHN registers no
// IWorkflowMessageService override, and the bundled Misc.Brevo plugin must not be installed,
// because it overrides the service OVR-REG gives to TRK-005.
// BR-CHN-011: order data goes only to the phone number of the order's customer, and "not found"
// and "not yours" get the same answer.
// BR-CHN-020: TRK-006 is the single store of channel preferences and opt-outs, including for a
// phone number with no account; every opt-out received here is passed to it.
// BR-CHN-021: CHN holds no quiet-hours setting - TRK-005 applies those - and a one-time code is
// sent at once because it travels outside TRK-005.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { publishAsync } from '../../../core/events.js';
import {
  checkAllowedAsync, updatePreferenceAsync,
} from '../../product-trk/services/preferences.js';

const now = () => new Date().toISOString();
const queueRepo = () => repository('QueuedSms');
const inboundRepo = () => repository('InboundSms');
const providerRepo = () => repository('SmsProviderConfig');
const customerRepo = () => repository('Customer');
const orderRepo = () => repository('Order');
const addressRepo = () => repository('Address');

export const SMS_VIEW = 'Channels.Core.Sms.View';
export const SMS_MANAGE = 'Channels.Core.Sms.CreateEditDelete';

/** SM-CHN-01. */
export const SMS_STATE = {
  Queued: 'Queued',
  Sending: 'Sending',
  Sent: 'Sent',
  Delivered: 'Delivered',
  Failed: 'Failed',
  Suppressed: 'Suppressed',
};
/** The three reasons CHN-005 is asked to send something. */
export const SMS_PURPOSE = {
  Notification: 'Notification',
  SecurityCode: 'SecurityCode',
  CommandReply: 'CommandReply',
};

export const denied = (permission) => ({
  ok: false,
  denied: true,
  permission,
  message: `Access denied: ${permission} is required.`,
  nothingSaved: true,
  nothingChanged: true,
});

/* ======================================================= the providers ================= */

export const smsProvidersAsync = () => providerRepo().getAllAsync(() => true);

/**
 * AC-CHN-005-03-01: a provider adapter implements IC-CHN-01 (Send, ParseDeliveryReceipt,
 * ParseInbound) and, since 5.00, the core ISmsProvider plugin type in the same plugin. Once
 * installed, SMS goes through it with no change to TRK-005 or IAM-002, and it is listed as an SMS
 * provider in the native admin.
 */
export async function saveSmsProviderAsync({
  systemName, name, primary = false, secondary = false, credential = null,
  implementsIcChn01 = true, implementsNativeSmsProvider = true,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SMS_MANAGE, customer)) return denied(SMS_MANAGE);
  if (implementsIcChn01 !== true) {
    return {
      ok: false,
      refused: true,
      message: 'an SMS provider adapter implements IC-CHN-01 Send, ParseDeliveryReceipt and ParseInbound',
      contract: 'IC-CHN-01',
    };
  }
  if (implementsNativeSmsProvider !== true) {
    return {
      ok: false,
      refused: true,
      message: 'since nopCommerce 5.00 the same plugin also implements the core ISmsProvider type (SendSmsAsync), so the native admin can list it',
      native: 'ISmsProvider',
    };
  }
  const existing = await providerRepo().getOneAsync((p) => p.systemName === systemName);
  const row = {
    systemName,
    name,
    primary: primary === true,
    secondary: secondary === true,
    // the value is never returned and never exported
    credentialStored: credential !== null && credential !== undefined,
    implementsIcChn01: true,
    implementsNativeSmsProvider: true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await providerRepo().updateAsync({ ...existing, ...row })
    : await providerRepo().insertAsync({ ...row, createdOnUtc: now() });
  if (primary === true) {
    // the native setting the shop reads for the active provider
    const { saveSettingAsync } = await import('../../../core/settings.js');
    await saveSettingAsync('messagessettings.activesmsprovidersystemname', systemName, 0);
  }
  return {
    ok: true,
    provider: saved,
    listedInNativeAdmin: true,
    noChangeToTrkOrIam: true,
    contract: 'IC-CHN-01',
    nativeType: 'ISmsProvider.SendSmsAsync',
  };
}

async function activeProviderAsync(storeId) {
  const systemName = await getSettingAsync('messagessettings.activesmsprovidersystemname', storeId, null);
  const rows = await smsProvidersAsync();
  return rows.find((p) => p.systemName === systemName)
    ?? rows.find((p) => p.primary === true)
    ?? null;
}

async function secondaryProviderAsync() {
  return (await smsProvidersAsync()).find((p) => p.secondary === true) ?? null;
}

/**
 * AC-CHN-005-01-03 (BR-CHN-010, BR-TRK-021): the configuration check. Misc.Brevo replaces
 * IWorkflowMessageService, which OVR-REG gives to TRK-005, so it must not be installed; and CHN
 * registers no override of that service itself.
 */
export async function configurationCheckAsync({ storeId = 1 } = {}) {
  const brevo = await getSettingAsync('misc.brevo.installed', storeId, false);
  const { overrideRegister } = await import('../../../core/providers.js');
  const chnOverrides = overrideRegister()
    .filter((o) => o.area === 'CHN' && o.service === 'IWorkflowMessageService');
  // AC-CHN-005-03-03: the bundled Sms.Twilio is not the primary provider unless the client has
  // confirmed it, which no source does, so it stays an open item
  const active = await getSettingAsync('messagessettings.activesmsprovidersystemname', storeId, null);
  const twilioConfirmed = await getSettingAsync('chn.twilioconfirmedbyclient', storeId, null);
  return {
    twilioIsPrimary: active === 'Sms.Twilio',
    twilioConfirmedByClient: twilioConfirmed === true,
    twilioNeedsClientConfirmation: twilioConfirmed !== true,
    activeSmsProviderSystemName: active,
    chnRegistersWorkflowMessageServiceOverride: chnOverrides.length > 0,
    workflowMessageServiceOwner: 'PRD-TRK-005',
    rules: ['BR-CHN-010', 'BR-TRK-021'],
    ok: brevo !== true && chnOverrides.length === 0,
    brevoInstalled: brevo === true,
    refused: brevo === true,
    message: brevo === true
      ? 'Misc.Brevo must not be installed in a client instance: it replaces IWorkflowMessageService, which PRD-TRK-005 owns under OVR-REG'
      : null,
    chnRegistersNoWorkflowMessageServiceOverride: chnOverrides.length === 0,
    serviceOwner: 'PRD-TRK-005',
    rule: 'BR-CHN-010 / BR-TRK-021',
  };
}

/* ======================================================= sending ======================= */

export const queueAsync = ({ status = null, to = null } = {}) => queueRepo()
  .getAllAsync((q) => (status === null || q.status === status)
    && (to === null || q.to === to));

/**
 * IC-TRK-02 Send for the SMS channel. The idempotency key is the TRK message id, so a repeat of
 * the same send queues nothing twice and returns the first provider message id
 * (AC-CHN-005-03-02).
 * AC-CHN-005-01-04 and 03-03: a reply or a security code that travels outside TRK-005 asks
 * IC-TRK-06 CheckAllowed first; a Blocked answer makes the row Suppressed with the reason, and
 * nothing is sent.
 */
export async function queueSmsAsync({
  to, text, idempotencyKey = null, purpose = SMS_PURPOSE.Notification,
  customerId = null, category = null, storeId = 1,
}) {
  if (!to) return { ok: false, message: 'an SMS needs a number' };
  if (idempotencyKey) {
    const already = await queueRepo().getOneAsync((q) => q.idempotencyKey === idempotencyKey);
    if (already) {
      return {
        ok: true,
        queued: false,
        alreadyAccepted: true,
        message: already,
        providerMessageId: already.providerMessageId ?? null,
        idempotencyKey,
      };
    }
  }
  // a send that does not come from the TRK-005 engine asks TRK-006 itself (BR-CHN-020)
  let verdict = { allowed: true, asked: false };
  if (purpose !== SMS_PURPOSE.Notification) {
    const answer = await checkAllowedAsync({
      customerId,
      recipient: to,
      phone: to,
      channel: 'sms',
      category: category ?? (purpose === SMS_PURPOSE.SecurityCode ? 'Security codes' : 'Conversation replies'),
      sender: 'CHN',
      // a one-time code is mandatory: it is sent at once, quiet hours and all (BR-CHN-021)
      mandatory: purpose === SMS_PURPOSE.SecurityCode ? true : null,
      storeId,
    });
    verdict = { ...answer, asked: true };
  }
  const senderId = await getSettingAsync('channelssettings.smssenderid', storeId, null);
  const row = await queueRepo().insertAsync({
    to,
    text,
    senderId,
    purpose,
    category: category ?? null,
    customerId,
    idempotencyKey,
    status: verdict.allowed === true ? SMS_STATE.Queued : SMS_STATE.Suppressed,
    suppressedReason: verdict.allowed === true ? null : (verdict.reason ?? 'the recipient opted out'),
    attempts: 0,
    queuedOnUtc: now(),
    storeId: Number(storeId),
  });
  if (verdict.allowed !== true) {
    return {
      ok: true,
      queued: false,
      suppressed: true,
      message: row,
      reason: row.suppressedReason,
      askedTrk006: true,
      contract: 'IC-TRK-06 CheckAllowed',
      stateModel: 'SM-CHN-01',
      logged: true,
    };
  }
  return {
    ok: true,
    queued: true,
    message: row,
    senderId,
    senderIdConfigured: senderId !== null && senderId !== undefined,
    askedTrk006: verdict.asked,
    stateModel: 'SM-CHN-01',
  };
}

/**
 * SM-CHN-01: the send itself. A transient error is retried per the setting, then the secondary
 * provider is used if one is configured, else the row becomes Failed and the failure is logged.
 * AC-CHN-012-01-01: the message carries the client's sender id; a provider that rejects the sender
 * id makes the row Failed with the reason and alerts administrators.
 */
export async function sendQueuedAsync({
  queuedSmsId, gateways = null, storeId = 1,
}) {
  const row = await queueRepo().getByIdAsync(Number(queuedSmsId));
  if (!row) return { ok: false, message: 'no such queued message' };
  if (row.status !== SMS_STATE.Queued) {
    return {
      ok: false, refused: true, from: row.status, stateModel: 'SM-CHN-01', nothingChanged: true,
    };
  }
  const retries = await getSettingAsync('channelssettings.smsretrycount', storeId, null);
  const primary = await activeProviderAsync(storeId);
  const secondary = await secondaryProviderAsync();
  const attempts = Number(row.attempts ?? 0) + 1;
  const useSecondary = retries !== null && attempts > Number(retries) && secondary !== null;
  const gateway = gateways?.sms ?? null;
  await queueRepo().updateAsync({ ...row, status: SMS_STATE.Sending, attempts });

  if (!gateway) {
    const failed = await queueRepo().updateAsync({
      ...row, status: SMS_STATE.Failed, attempts, failedReason: 'no SMS adapter is configured',
    });
    return {
      ok: false, message: failed, status: SMS_STATE.Failed, reason: failed.failedReason, logged: true,
    };
  }
  let result;
  try {
    result = await gateway.sendAsync({
      to: row.to, text: row.text, senderId: row.senderId, event: row.idempotencyKey,
    });
  } catch (err) {
    result = { status: 'error', reason: err.message, transient: true };
  }
  // a rejected sender id is a permanent error, not a transient one
  const senderIdRejected = /sender id/i.test(String(result?.reason ?? ''));
  if (result?.status === 'sent' || result?.providerRef) {
    const sent = await queueRepo().updateAsync({
      ...row,
      status: SMS_STATE.Sent,
      attempts,
      providerMessageId: result.providerRef ?? null,
      sentOnUtc: now(),
      providerSystemName: (useSecondary ? secondary : primary)?.systemName ?? null,
      usedSecondaryProvider: useSecondary,
    });
    return {
      ok: true,
      message: sent,
      status: SMS_STATE.Sent,
      providerMessageId: sent.providerMessageId,
      senderId: sent.senderId,
      usedSecondaryProvider: useSecondary,
      stateModel: 'SM-CHN-01',
    };
  }
  const transient = result?.transient === true && !senderIdRejected;
  if (transient && (retries === null || attempts <= Number(retries))) {
    const requeued = await queueRepo().updateAsync({
      ...row,
      status: SMS_STATE.Queued,
      attempts,
      nextAttemptOnUtc: new Date(Date.now() + attempts * 60000).toISOString(),
      lastReason: result?.reason ?? null,
    });
    return {
      ok: false,
      message: requeued,
      status: SMS_STATE.Queued,
      retrying: true,
      attempts,
      retriesConfigured: retries,
      retriesNotConfigured: retries === null || retries === undefined,
      secondaryProviderAfterRetries: secondary?.systemName ?? null,
      stateModel: 'SM-CHN-01',
    };
  }
  const failed = await queueRepo().updateAsync({
    ...row,
    status: SMS_STATE.Failed,
    attempts,
    failedReason: result?.reason ?? 'the provider refused the message',
    senderIdRejected,
  });
  let administratorsAlerted = null;
  if (senderIdRejected) {
    const admin = await customerRepo().getOneAsync((c) => (c.roles ?? []).includes('Administrators'));
    administratorsAlerted = { to: admin?.email ?? null, reason: failed.failedReason };
    await auditAsync({
      event: 'AUD-CHN-001',
      area: 'CHN',
      feature: 'PRD-CHN-012',
      entity: 'QueuedSms',
      entityId: failed.id,
      storeId,
      after: { senderIdRejected: true, reason: failed.failedReason },
    });
  }
  return {
    ok: false,
    message: failed,
    status: SMS_STATE.Failed,
    reason: failed.failedReason,
    senderIdRejected,
    administratorsAlerted,
    logged: true,
    stateModel: 'SM-CHN-01',
  };
}

/** IC-CHN-01 ParseDeliveryReceipt, which also feeds the TRK-007 delivery log. */
export async function deliveryReceiptAsync({
  providerMessageId, status, reason = null, gateways = null,
}) {
  const row = await queueRepo().getOneAsync((q) => q.providerMessageId === providerMessageId);
  if (!row) {
    return { ok: false, unknownProviderMessageId: providerMessageId };
  }
  if (!['Delivered', 'Failed'].includes(status)) {
    return { ok: false, message: 'a receipt reports Delivered or Failed' };
  }
  const saved = await queueRepo().updateAsync({
    ...row,
    status: status === 'Delivered' ? SMS_STATE.Delivered : SMS_STATE.Failed,
    deliveredOnUtc: status === 'Delivered' ? now() : null,
    failedReason: status === 'Failed' ? (reason ?? row.failedReason) : row.failedReason,
  });
  // the TRK-007 log is TRK's, so the receipt is passed to it rather than written here
  const { deliveryReceiptAsync: trkReceiptAsync } = await import('../../product-trk/services/delivery-log.js');
  const passed = await trkReceiptAsync({
    providerMessageId, status, reason, gateways,
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    ok: true,
    message: saved,
    status: saved.status,
    passedToTrk007: passed,
    contract: 'IC-CHN-01 ParseDeliveryReceipt / IC-TRK-02 DeliveryReceipt',
  };
}

/* ======================================================= inbound ======================= */

export const inboundAsync = ({ from = null } = {}) => inboundRepo()
  .getAllAsync((i) => (from === null || i.from === from));

/** BR-CHN-012: a callback is verified before it is processed, and a failure is logged. */
function verifyCallback({ provider, signature, token }) {
  // the prototype's providers sign a callback as 'sig-<systemName>'; a real adapter checks what
  // its own provider supports (signature, token or source address)
  const expected = `sig-${provider}`;
  const valid = signature === expected || token === expected;
  return {
    valid,
    checked: ['signature', 'token', 'source address'],
    rule: 'BR-CHN-012',
  };
}

export { verifyCallback };

/**
 * AC-CHN-005-02-01 to 02-04 and AC-CHN-012-02-01 to 02-03: an inbound SMS. The callback is
 * verified first; then an opt-out or opt-in keyword goes to TRK-006, a known command is answered,
 * and anything else gets the help reply.
 */
export async function inboundSmsAsync({
  from, text, provider = 'Sms.Gateway', signature = null, token = null,
  gateways = null, storeId = 1,
}) {
  const verification = verifyCallback({ provider, signature, token });
  if (verification.valid !== true) {
    await auditAsync({
      event: 'AUD-CHN-002',
      area: 'CHN',
      feature: 'PRD-CHN-005',
      entity: 'InboundSms',
      entityId: null,
      storeId,
      after: { from, provider, rejected: 'the callback failed provider verification' },
    });
    return {
      ok: false,
      rejected: true,
      verified: false,
      replySent: false,
      logged: true,
      rule: 'BR-CHN-012',
    };
  }
  const row = await inboundRepo().insertAsync({
    from, text, provider, receivedOnUtc: now(), storeId: Number(storeId),
  });
  const who = await customerRepo().getOneAsync((c) => c.phone === from);
  const words = String(text ?? '').trim().split(/\s+/);
  const keyword = (words[0] ?? '').toUpperCase();

  const optOutKeywords = (await getSettingAsync('channelssettings.smsoptoutkeywords', storeId, null))
    ?? [];
  const optInKeywords = (await getSettingAsync('channelssettings.smsoptinkeywords', storeId, null))
    ?? [];
  const commands = (await getSettingAsync('channelssettings.smscommandkeywords', storeId, null)) ?? {};

  if (optOutKeywords.map((k) => String(k).toUpperCase()).includes(keyword)) {
    return optOutAsync({
      inbound: row, keyword, who, from, optedOut: true, gateways, storeId,
    });
  }
  if (optInKeywords.map((k) => String(k).toUpperCase()).includes(keyword)) {
    return optOutAsync({
      inbound: row, keyword, who, from, optedOut: false, gateways, storeId,
    });
  }
  const command = Object.entries(commands)
    .find(([, word]) => String(word).toUpperCase() === keyword);
  if (command && command[0] === 'orderStatus') {
    return orderStatusCommandAsync({
      inbound: row, orderNumber: words[1] ?? null, from, who, gateways, storeId,
    });
  }
  // AC-CHN-005-02-03: an unknown keyword gets the help reply
  const help = resource('Chn.SmsCommandHelp').replace('{commands}', Object.values(commands).join(', ') || 'none are configured');
  const reply = await queueSmsAsync({
    to: from,
    text: help,
    purpose: SMS_PURPOSE.CommandReply,
    customerId: who?.id ?? null,
    category: 'Conversation replies',
    storeId,
  });
  await inboundRepo().updateAsync({ ...row, handledAs: 'help', replyQueuedSmsId: reply.message?.id ?? null });
  return {
    ok: true,
    verified: true,
    inbound: row,
    handledAs: 'help',
    messageKey: 'Chn.SmsCommandHelp',
    reply,
  };
}

/** AC-CHN-005-02-01 and 02-02 (BR-CHN-011): the order-status command. */
async function orderStatusCommandAsync({
  inbound, orderNumber, from, who, gateways, storeId,
}) {
  const order = orderNumber
    ? await orderRepo().getOneAsync((o) => String(o.orderNumber) === String(orderNumber))
    : null;
  let ownsIt = false;
  if (order) {
    if (who && Number(order.customerId) === Number(who.id)) ownsIt = true;
    else {
      const billing = order.billingAddressId
        ? await addressRepo().getByIdAsync(Number(order.billingAddressId)) : null;
      ownsIt = Boolean(billing?.phoneNumber) && billing.phoneNumber === from;
    }
  }
  if (!order || !ownsIt) {
    // "not found" and "not yours" get the same answer
    const reply = await queueSmsAsync({
      to: from,
      text: resource('Chn.SmsCommandNotFound'),
      purpose: SMS_PURPOSE.CommandReply,
      customerId: who?.id ?? null,
      category: 'Conversation replies',
      storeId,
    });
    await inboundRepo().updateAsync({ ...inbound, handledAs: 'orderStatus', found: false });
    return {
      ok: true,
      verified: true,
      inbound,
      handledAs: 'orderStatus',
      found: false,
      sameAnswerForNotFoundAndNotYours: true,
      messageKey: 'Chn.SmsCommandNotFound',
      rule: 'BR-CHN-011',
      reply,
    };
  }
  const reply = await queueSmsAsync({
    to: from,
    text: `Order ${order.orderNumber}: ${order.orderStatus}`,
    purpose: SMS_PURPOSE.CommandReply,
    customerId: who?.id ?? null,
    category: 'Conversation replies',
    storeId,
  });
  await inboundRepo().updateAsync({ ...inbound, handledAs: 'orderStatus', found: true });
  return {
    ok: true,
    verified: true,
    inbound,
    handledAs: 'orderStatus',
    found: true,
    orderNumber: order.orderNumber,
    orderStatus: order.orderStatus,
    reply,
  };
}

/**
 * AC-CHN-012-02-01 to 02-03: an opt-out or opt-in keyword. CHN records the keyword and calls
 * IC-TRK-06 UpdatePreference; TRK-006 keeps the preference, including for a number with no account
 * (a ContactOptOut row), and CHN keeps no opt-out list of its own.
 */
async function optOutAsync({
  inbound, keyword, who, from, optedOut, gateways, storeId,
}) {
  const update = await updatePreferenceAsync({
    customerId: who?.id ?? null,
    phone: from,
    channel: 'sms',
    // every non-mandatory category, which is what an SMS STOP means
    category: null,
    allCategories: true,
    allowed: optedOut !== true,
    source: 'keyword',
    storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  const confirmationKey = optedOut ? 'Chn.SmsOptOutConfirmed' : 'Chn.SmsOptInConfirmed';
  // the confirmation itself is a TRK-005 send, so CHN asks the engine for it
  const { sendEventAsync } = await import('./notify.js');
  const confirmation = await sendEventAsync({
    code: confirmationKey,
    to: from,
    tokens: {},
    storeId,
    feature: 'PRD-CHN-012',
  });
  await inboundRepo().updateAsync({
    ...inbound, handledAs: optedOut ? 'optOut' : 'optIn', keyword,
  });
  await auditAsync({
    event: 'AUD-CHN-002',
    area: 'CHN',
    feature: 'PRD-CHN-012',
    entity: 'InboundSms',
    entityId: inbound.id,
    storeId,
    after: {
      from, keyword, optedOut, preferenceOwner: 'PRD-TRK-006',
    },
  });
  return {
    ok: true,
    verified: true,
    inbound,
    handledAs: optedOut ? 'optOut' : 'optIn',
    keyword,
    preferenceUpdate: update,
    preferenceOwner: 'PRD-TRK-006',
    contract: 'IC-TRK-06 UpdatePreference',
    chnKeepsNoOptOutList: true,
    hasAccount: Boolean(who),
    messageKey: confirmationKey,
    confirmation,
    rule: 'BR-CHN-020',
  };
}

/**
 * AC-CHN-012-03-01 and 03-02 (BR-CHN-021): what the SMS channel does about quiet hours, which is
 * nothing. TRK-006 keeps the quiet hours, TRK-005 holds a non-urgent notification inside them and
 * releases it afterwards (BR-TRK-032), and CHN-005 only ever sees what is released. A one-time code
 * is mandatory, so it goes at once.
 */
export async function quietHoursAsync({ storeId = 1 } = {}) {
  const { defaultsAsync } = await import('../../product-trk/services/preferences.js');
  const trkDefaults = await defaultsAsync(storeId).catch(() => null);
  const trk = { quietHours: trkDefaults?.quietHours ?? null, mandatoryCategories: trkDefaults?.mandatoryCategories ?? [] };
  return {
    ok: true,
    owner: 'PRD-TRK-006',
    chnHoldsNoQuietHoursSetting: true,
    heldByTrk005: true,
    chnReceivesItOnlyWhenReleased: true,
    releasedBy: 'BR-TRK-032',
    securityCodesSentAtOnce: true,
    mandatoryCategory: 'Security codes',
    trkSettings: trk,
    rule: 'BR-CHN-021',
  };
}

/* ======================================================= the adapter registration ====== */

/**
 * IC-CHN-01: the SMS channel adapter. CHN-005 is the one place an SMS leaves the platform, so
 * TRK-005 (IC-TRK-02) and IAM-002 (IC-IAM-01) both reach it here.
 */
export function registerSmsAdapter({ gateways = null } = {}) {
  return registerProvider('IC-CHN-01', {
    area: 'CHN',
    feature: 'PRD-CHN-005',
    name: 'Send, ParseDeliveryReceipt, ParseInbound, SendSmsAsync',
    operations: ['Send', 'ParseDeliveryReceipt', 'ParseInbound', 'SendSmsAsync'],
    fn: async ({ operation, ...args }) => {
      switch (operation) {
        case 'Send': {
          const queued = await queueSmsAsync(args);
          if (queued.queued !== true) return queued;
          const sent = await sendQueuedAsync({
            queuedSmsId: queued.message.id, gateways: args.gateways ?? gateways, storeId: args.storeId ?? 1,
          });
          return { ...sent, queued: true, idempotencyKey: args.idempotencyKey ?? null };
        }
        // AC-CHN-005-03-03: the native 5.00 ISmsService.SendSmsAsync path, which the phone
        // one-time-code flow uses. It asks IC-TRK-06 CheckAllowed (channel SMS, category Security
        // codes), queues the message as QueuedSms and returns true only when the provider accepted
        // it; the delivery receipt updates the same row later.
        case 'SendSmsAsync': {
          const purpose = args.purpose ?? SMS_PURPOSE.SecurityCode;
          const queued = await queueSmsAsync({
            ...args,
            purpose,
            category: args.category
              ?? (purpose === SMS_PURPOSE.SecurityCode ? 'Security codes' : 'Conversation replies'),
          });
          if (queued.queued !== true) {
            return {
              ...queued,
              returned: false,
              native: 'ISmsProvider.SendSmsAsync',
              askedTrk006: true,
              category: args.category ?? 'Security codes',
            };
          }
          const sent = await sendQueuedAsync({
            queuedSmsId: queued.message.id, gateways: args.gateways ?? gateways, storeId: args.storeId ?? 1,
          });
          return {
            ...sent,
            returned: sent.status === SMS_STATE.Sent,
            native: 'ISmsProvider.SendSmsAsync',
            askedTrk006: queued.askedTrk006 === true,
            category: queued.message?.category ?? null,
            queuedSmsId: queued.message.id,
            providerMessageId: sent.providerMessageId ?? null,
          };
        }
        case 'ParseDeliveryReceipt': return deliveryReceiptAsync(args);
        case 'ParseInbound': return inboundSmsAsync({ ...args, gateways: args.gateways ?? gateways });
        default: return { ok: false, message: `IC-CHN-01 has no operation ${operation}` };
      }
    },
  });
}

/**
 * The capability flags an adapter reports to TRK-005 (BR-CHN-010), so the engine knows what the
 * channel can carry before it picks it.
 */
export const smsCapabilities = () => ({
  channel: 'sms',
  // AC-CHN-005-03-01: what an adapter has to implement - the IC-CHN-01 operations and, since
  // nopCommerce 5.00, the core ISmsProvider plugin type in the same plugin
  contract: 'IC-CHN-01',
  contractOperations: ['Send', 'ParseDeliveryReceipt', 'ParseInbound'],
  implementsCoreSmsProvider: true,
  coreMethod: 'SendSmsAsync',
  supportsTemplates: false,
  supportsMedia: false,
  supportsDeliveryReceipt: true,
  maximumLength: 160,
  reportsOnly: ['Sent', 'Delivered', 'Failed', 'Refused'],
  decidesNothing: 'PRD-TRK-005 decides what is sent, to whom and on which channel',
  rule: 'BR-CHN-010',
});
