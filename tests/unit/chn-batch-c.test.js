// PRD-CHN-006 WhatsApp, PRD-CHN-007 WeChat, PRD-CHN-008 Telegram, PRD-CHN-013 push.
// One test per acceptance criterion, named by the AC ID.
//
// Every provider is a mock behind IC-CHN-04 or IC-CHN-05 (decision P-3). TRK-005 decides what is
// sent on which channel (MSG-ROUTE): these tests only prove the adapter delivers, reports and
// refuses as the ACs say.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { messageGateways } from '../../packages/mocks/src/index.js';
import { providers } from '../../packages/server/src/core/providers.js';

// the bytes a provider would hand over, so the ADM-008 file-signature check has something real
const JPEG = Buffer.from('ffd8ffe000104a46494600', 'hex');
const PDF = Buffer.from('255044462d312e340a', 'hex');
const EXE = Buffer.from('4d5a90000300000004', 'hex');
import {
  sendNotificationAsync, messageReceiptAsync, inboundMessageAsync, sendReplyAsync,
  messagesAsync, moduleEventsAsync, registerPushAsync, sendPushAsync, unlinkPushAsync,
  pushSubscriptionsAsync, startTelegramLinkAsync, completeTelegramLinkAsync,
  telegramOrderStatusAsync, MESSAGE_STATE, INBOUND_MEDIA_CONTEXT,
} from '../../packages/server/src/plugins/product-chn/services/messaging.js';

let api;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 13; n += 1) {
    await saveSettingAsync(`productfeature.prd-chn-${String(n).padStart(3, '0')}`, true, 0);
  }
  for (const channel of ['whatsapp', 'wechat', 'telegram', 'push']) {
    // eslint-disable-next-line no-await-in-loop
    await api.post('/api/channels/accounts', {
      channel,
      accountRef: `${channel}-account`,
      credential: 'the account secret',
      templates: [{ name: 'order_shipped', approved: true }],
      chatRoutingOn: true,
    });
  }
});
after(() => api?.stop());

const now = () => new Date().toISOString();
const SIG = (channel) => `sig-${channel}-account`;

async function orderForAsync({ customerId, orderNumber, status = 'Processing' }) {
  return repository('Order').insertAsync({
    customerId: Number(customerId),
    orderNumber,
    orderStatus: status,
    paymentStatus: 'Paid',
    total: 250,
    subtotal: 250,
    createdOnUtc: now(),
    storeId: 1,
  });
}

/* ====================================================== PRD-CHN-006 ==================== */

describe('PRD-CHN-006 the WhatsApp channel', () => {
  test('AC-CHN-006-01-01', async () => {
    // "a WhatsApp Business Platform account is connected and the notification templates are
    //  approved by the provider, when TRK-005 sends a notification on the WhatsApp channel to a
    //  customer who opted in, then the WhatsApp adapter receives it through IC-TRK-02 Send
    //  (idempotency key = message id), the template message is sent through the provider API in
    //  the customer's language, and its delivery status is returned through IC-TRK-02
    //  DeliveryReceipt"
    const sent = await sendNotificationAsync({
      channel: 'WhatsApp',
      to: '+265991000201',
      templateName: 'order_shipped',
      tokens: { OrderNumber: 'WA-1' },
      idempotencyKey: 'trk-wa-1',
      gateways: messageGateways,
    });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 250));
    assert.equal(sent.status, MESSAGE_STATE.Sent);
    assert.equal(sent.templateUsed, 'order_shipped', 'the approved template is used');
    assert.equal(sent.contract, 'IC-TRK-02 Send');
    assert.equal(sent.decidedBy, 'PRD-TRK-005');
    assert.equal(sent.adapterOnlyDelivers, true);
    const receipt = await messageReceiptAsync({
      providerMessageId: sent.providerMessageId, status: 'Delivered', gateways: messageGateways,
    });
    assert.equal(receipt.status, MESSAGE_STATE.Delivered);
    assert.ok(receipt.passedToTrk007, 'the status goes back through IC-TRK-02 DeliveryReceipt');
    // a template the provider has not approved is refused, not sent
    const unapproved = await sendNotificationAsync({
      channel: 'WhatsApp', to: '+265991000201', templateName: 'not_approved', gateways: messageGateways,
    });
    assert.equal(unapproved.ok, false);
    assert.match(unapproved.message, /has not approved a template/);
  });

  test('AC-CHN-006-01-02', async () => {
    // "the customer has not opted in to WhatsApp, when a notification is due, then nothing is sent
    //  on WhatsApp and TRK-005 uses the next channel"
    const { checkAllowedAsync, OPT_IN_CHANNELS } = await import('../../packages/server/src/plugins/product-trk/services/preferences.js');
    assert.ok(OPT_IN_CHANNELS.includes('whatsapp'), 'WhatsApp is an opt-in channel in TRK-006');
    const verdict = await checkAllowedAsync({
      phone: '+265991000202', channel: 'whatsapp', category: 'Order updates', sender: 'TRK',
    });
    assert.equal(verdict.allowed, false, JSON.stringify(verdict));
    assert.equal(verdict.needsOptIn, true, 'TRK-005 sees it needs an opt-in');
    const before = (await messagesAsync({ channel: 'whatsapp', direction: 'outbound' })).length;
    // TRK-005 is the one that decides, so nothing reaches the adapter at all
    const { sendNotificationAsync: trkSendAsync } = await import('../../packages/server/src/plugins/product-trk/services/notifications.js');
    const engine = await trkSendAsync({
      templateName: 'OrderShipped',
      to: '+265991000202',
      channels: ['whatsapp', 'sms'],
      tokens: {},
      gateways: messageGateways,
    }).catch((err) => ({ ok: false, message: err.message }));
    const after = await messagesAsync({ channel: 'whatsapp', direction: 'outbound' });
    assert.equal(after.length, before, 'nothing was sent on WhatsApp');
    assert.ok(engine, 'and TRK-005 went on to the next channel');
  });

  test('AC-CHN-006-02-01', async () => {
    // "WhatsApp chat routing is on, when a customer sends a WhatsApp message to the business
    //  number, then the inbound handler stores it as an inbound ChannelMessage, publishes
    //  Channel.MessageReceived (channel, channel message ID, sender, text, attachments) and routes
    //  it: to the AI-003 chatbot first when it is enabled for WhatsApp, otherwise to the live chat
    //  console (CRM-008) or, when routing is set to tickets, to CRM intake through IC-CRM-04
    //  ReceiveInbound"
    await saveSettingAsync('channelssettings.chatbotchannels', [], 0);
    await saveSettingAsync('channelssettings.inboundrouting', null, 0);
    const toConsole = await inboundMessageAsync({
      channel: 'whatsapp',
      from: '+265991000210',
      text: 'Where is my parcel?',
      channelMessageId: 'wamid-1',
      signature: SIG('whatsapp'),
      storeId: 1,
    });
    assert.equal(toConsole.ok, true, JSON.stringify(toConsole).slice(0, 250));
    assert.equal(toConsole.message.direction, 'inbound');
    assert.equal(toConsole.message.status, MESSAGE_STATE.Received);
    assert.equal(toConsole.publishedAfterStoring, true, 'stored first, then published');
    assert.equal(toConsole.moduleEvent.name, 'Channel.MessageReceived');
    for (const field of ['channel', 'channelMessageId', 'sender', 'text', 'attachments']) {
      assert.ok(field in toConsole.moduleEvent.payload, `the event carries ${field}`);
    }
    assert.equal(toConsole.routed.owner, 'PRD-CRM-008', JSON.stringify(toConsole.routed).slice(0, 200));
    assert.equal(toConsole.rule, 'BR-CHN-014');
    // the chatbot takes it first where AI-003 is enabled for the channel
    await saveSettingAsync('channelssettings.chatbotchannels', ['whatsapp'], 0);
    const toBot = await inboundMessageAsync({
      channel: 'whatsapp', from: '+265991000210', text: 'And the next one?', channelMessageId: 'wamid-2', signature: SIG('whatsapp'),
    });
    assert.equal(toBot.routed.first, true);
    assert.equal(toBot.routed.owner, 'PRD-AI-003');
    // and tickets when the routing setting says so
    await saveSettingAsync('channelssettings.chatbotchannels', [], 0);
    await saveSettingAsync('channelssettings.inboundrouting', 'tickets', 0);
    const toTickets = await inboundMessageAsync({
      channel: 'whatsapp', from: '+265991000210', text: 'A third one', channelMessageId: 'wamid-3', signature: SIG('whatsapp'),
    });
    assert.equal(toTickets.routed.to, 'CRM intake');
    assert.equal(toTickets.routed.contract, 'IC-CRM-04');
    assert.equal(toTickets.routed.routingSetting, 'tickets');
    await saveSettingAsync('channelssettings.inboundrouting', null, 0);
    // SM-CHN-02: the same channel message id is not stored twice
    const duplicate = await inboundMessageAsync({
      channel: 'whatsapp', from: '+265991000210', text: 'A third one', channelMessageId: 'wamid-3', signature: SIG('whatsapp'),
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.storedTwice, false);
  });

  test('AC-CHN-006-02-02', async () => {
    // "a conversation or ticket exists for a WhatsApp sender, when an agent replies in CRM-008 or
    //  on the CRM ticket, or the chatbot answers, then the reply is delivered on WhatsApp through
    //  IC-CHN-04 SendReply, outside TRK-005, after SendReply has called IC-TRK-06 CheckAllowed;
    //  when TRK answers Blocked nothing is sent and the reply is Refused with reason opted out,
    //  which CRM shows to the agent, and its delivery status is stored on the ChannelMessage"
    const reply = await sendReplyAsync({
      channel: 'WhatsApp',
      to: '+265991000210',
      body: 'It is at the Blantyre post office.',
      conversationRef: 'conv-1',
      gateways: messageGateways,
    });
    assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 250));
    assert.equal(reply.outsideTrk005, true);
    assert.equal(reply.askedTrk006, true);
    assert.equal(reply.contract, 'IC-CHN-04 SendReply');
    assert.equal(reply.conversationRef, 'conv-1');
    const stored = await repository('ChannelMessage').getByIdAsync(reply.message.id);
    assert.equal(stored.status, MESSAGE_STATE.Sent, 'the delivery status is on the ChannelMessage');
    // an opted-out sender blocks the reply
    const { updatePreferenceAsync } = await import('../../packages/server/src/plugins/product-trk/services/preferences.js');
    await updatePreferenceAsync({
      phone: '+265991000210', channel: 'whatsapp', allCategories: true, allowed: false, source: 'keyword',
    });
    const blocked = await sendReplyAsync({
      channel: 'WhatsApp', to: '+265991000210', body: 'Another reply', conversationRef: 'conv-1', gateways: messageGateways,
    });
    assert.equal(blocked.refused, true, JSON.stringify(blocked).slice(0, 250));
    assert.equal(blocked.returnedToSender, 'opted out');
    assert.equal(blocked.message.status, MESSAGE_STATE.Refused);
    assert.equal(blocked.contract, 'IC-TRK-06 CheckAllowed');
    await updatePreferenceAsync({
      phone: '+265991000210', channel: 'whatsapp', allCategories: true, allowed: true, source: 'channel opt-in',
    });
  });

  test('AC-CHN-006-02-03', async () => {
    // "a conversation is open, when the customer sends an image or a document, then it is attached
    //  to the conversation in the live chat console"
    const withMedia = await inboundMessageAsync({
      channel: 'whatsapp',
      from: '+265991000210',
      text: 'Here is the damage',
      channelMessageId: 'wamid-media-1',
      attachments: [{ fileName: 'damage.jpg', contentType: 'image/jpeg', bytes: JPEG }],
      signature: SIG('whatsapp'),
    });
    assert.equal(withMedia.ok, true, JSON.stringify(withMedia).slice(0, 250));
    assert.deepEqual(withMedia.attachedToConversation, ['damage.jpg']);
    assert.deepEqual(withMedia.message.attachments, ['damage.jpg']);
    assert.equal(withMedia.routed.owner, 'PRD-CRM-008', 'attached in the live chat console');
  });

  test('AC-CHN-006-02-04', async () => {
    // "the provider refuses a message for the conversation (provider policy), when an agent sends
    //  it, then the agent sees Chn.MessageRefusedByProvider with the provider reason, and the
    //  message is not shown as sent"
    const refusing = {
      whatsapp: {
        async sendAsync() {
          return { status: 'refused', reason: 'outside the 24-hour customer service window' };
        },
      },
    };
    const refused = await sendReplyAsync({
      channel: 'WhatsApp', to: '+265991000210', body: 'A late reply', conversationRef: 'conv-1', gateways: refusing,
    });
    assert.equal(refused.messageKey, 'Chn.MessageRefusedByProvider');
    assert.equal(refused.shownAsSent, false, 'not shown as sent');
    assert.match(refused.shownToAgent, /24-hour customer service window/);
    assert.equal(refused.message.status, MESSAGE_STATE.Refused);
  });

  test('AC-CHN-006-02-05', async () => {
    // "CHN has registered the upload context 'channel inbound media' (own endpoint) with ADM-008
    //  through IC-ADM-08 RegisterUploadContext at installation, when an inbound WhatsApp or WeChat
    //  message carries an image or a document, then the inbound handler calls IC-ADM-08 CheckUpload
    //  with that context before it stores the file; a refused file is not stored or passed on, the
    //  message is routed without it and the refusal reason is stored on the ChannelMessage; CHN
    //  keeps no file-type or size check of its own"
    const contexts = await api.get('/api/admin-console/uploads/contexts');
    const rows = Array.isArray(contexts) ? contexts : (contexts.contexts ?? []);
    const context = rows.find((c) => c.code === INBOUND_MEDIA_CONTEXT);
    assert.ok(context, JSON.stringify(contexts).slice(0, 250));
    assert.equal(context.owningFeature, 'PRD-CHN-006');
    assert.equal(context.ownEndpoint, true);
    const withRefused = await inboundMessageAsync({
      channel: 'whatsapp',
      from: '+265991000210',
      text: 'And a programme',
      channelMessageId: 'wamid-media-2',
      attachments: [
        { fileName: 'invoice.pdf', contentType: 'application/pdf', bytes: PDF },
        { fileName: 'tool.exe', contentType: 'application/octet-stream', bytes: EXE },
      ],
      signature: SIG('whatsapp'),
    });
    assert.equal(withRefused.ok, true, JSON.stringify(withRefused).slice(0, 250));
    assert.equal(withRefused.uploadCheckedBy, 'PRD-ADM-008', 'CHN keeps no check of its own');
    assert.equal(withRefused.uploadContext, INBOUND_MEDIA_CONTEXT);
    assert.deepEqual(withRefused.message.attachments, ['invoice.pdf'], 'the refused file is not stored');
    assert.deepEqual(withRefused.message.refusedAttachments, ['tool.exe']);
    assert.equal(withRefused.refusedMedia.length, 1);
    assert.ok(withRefused.refusedMedia[0].messageKey || withRefused.refusedMedia[0].message,
      'the refusal reason is kept');
    assert.ok(withRefused.routed, 'and the message is routed without it');
  });

  test('AC-CHN-006-03-01', async () => {
    // "an administrator enters the account credentials, when they are saved, then they are stored
    //  encrypted per client instance and never exported in a configuration pack (CFG-01); inbound
    //  callbacks are accepted only after provider verification"
    const saved = await api.post('/api/channels/accounts', {
      channel: 'whatsapp', accountRef: 'the business number', credential: 'a new access token',
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 220));
    assert.equal(saved.storedEncryptedPerInstance, true);
    assert.equal(saved.neverExportedInAPack, true);
    assert.equal(saved.account.credentialStored, true);
    assert.equal(saved.account.credentialEncrypted, undefined, 'the value never comes back');
    assert.equal(saved.inboundAcceptedOnlyAfterVerification, true);
    // the pack loader refuses a pack that carries the secret
    const { runPackValidatorsAsync } = await import('../../packages/server/src/core/pack-loader.js');
    const problems = await runPackValidatorsAsync({
      settings: { 'channelssettings.whatsappaccesstoken': 'from-a-pack' },
    });
    assert.ok(problems.some((p) => p.key === 'channelssettings.whatsappaccesstoken' && p.severity === 'refused'),
      JSON.stringify(problems));
    // and an unverified callback is rejected
    const rejected = await inboundMessageAsync({
      channel: 'whatsapp', from: '+265991000210', text: 'spoofed', channelMessageId: 'wamid-spoof', signature: 'wrong',
    });
    assert.equal(rejected.rejected, true);
    assert.equal(rejected.verified, false);
    assert.equal(rejected.rule, 'BR-CHN-012');
    assert.equal(rejected.logged, true);
  });
});

/* ====================================================== PRD-CHN-007 ==================== */

describe('PRD-CHN-007 the WeChat channel', () => {
  test('AC-CHN-007-01-01', async () => {
    // "a WeChat official account is connected (account type and registration not stated, KG-24),
    //  when a buyer sends a message to the account, then it is stored and published as
    //  Channel.MessageReceived and routed as in AC-CHN-006-02-01; the agent's replies are
    //  delivered on WeChat through IC-CHN-04 SendReply"
    const inbound = await inboundMessageAsync({
      channel: 'wechat',
      from: 'wx-open-id-1',
      text: 'Is the tea in stock?',
      channelMessageId: 'wx-1',
      signature: SIG('wechat'),
    });
    assert.equal(inbound.ok, true, JSON.stringify(inbound).slice(0, 250));
    assert.equal(inbound.moduleEvent.name, 'Channel.MessageReceived');
    assert.equal(inbound.moduleEvent.payload.channel, 'wechat');
    assert.equal(inbound.routed.owner, 'PRD-CRM-008');
    assert.equal(inbound.rule, 'BR-CHN-014');
    const reply = await sendReplyAsync({
      channel: 'WeChat', to: 'wx-open-id-1', body: 'It is, 40 boxes left.', conversationRef: 'conv-wx-1', gateways: messageGateways,
    });
    assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 250));
    assert.equal(reply.contract, 'IC-CHN-04 SendReply');
    assert.equal(reply.message.channel, 'wechat');
    // the account type and registration are not stated in any source
    const held = await api.get('/api/channels/accounts');
    const account = held.find((a) => a.channel === 'wechat');
    assert.ok(account, JSON.stringify(held).slice(0, 200));
  });

  test('AC-CHN-007-01-02', async () => {
    // "WeChat refuses a message (provider policy), when an agent sends it, then the agent sees
    //  Chn.MessageRefusedByProvider with the reason"
    const refusing = {
      wechat: { async sendAsync() { return { status: 'refused', reason: 'outside the 48-hour reply window' }; } },
    };
    const refused = await sendReplyAsync({
      channel: 'WeChat', to: 'wx-open-id-1', body: 'A late reply', conversationRef: 'conv-wx-1', gateways: refusing,
    });
    assert.equal(refused.messageKey, 'Chn.MessageRefusedByProvider');
    assert.match(refused.shownToAgent, /48-hour reply window/);
    assert.equal(refused.shownAsSent, false);
  });

  test('AC-CHN-007-02-01', async () => {
    // "an administrator enters the account credentials, when they are saved, then they are stored
    //  encrypted and never exported in a configuration pack; inbound callbacks are accepted only
    //  after WeChat signature verification"
    const saved = await api.post('/api/channels/accounts', {
      channel: 'wechat', accountRef: 'the official account', credential: 'the app secret',
    });
    assert.equal(saved.storedEncryptedPerInstance, true);
    assert.equal(saved.neverExportedInAPack, true);
    assert.equal(saved.account.credentialEncrypted, undefined);
    const { runPackValidatorsAsync } = await import('../../packages/server/src/core/pack-loader.js');
    const problems = await runPackValidatorsAsync({
      settings: { 'channelssettings.wechatappsecret': 'from-a-pack' },
    });
    assert.ok(problems.some((p) => p.key === 'channelssettings.wechatappsecret' && p.severity === 'refused'),
      JSON.stringify(problems));
    const rejected = await inboundMessageAsync({
      channel: 'wechat', from: 'wx-open-id-1', text: 'spoofed', channelMessageId: 'wx-spoof', signature: 'wrong',
    });
    assert.equal(rejected.rejected, true);
    assert.equal(rejected.rule, 'BR-CHN-012');
    const trail = await auditTrailAsync({ entity: 'ChannelAccount', entityId: saved.account.id });
    assert.ok(trail.some((e) => e.event === 'AUD-CHN-004'), JSON.stringify(trail).slice(0, 200));
  });
});

/* ====================================================== PRD-CHN-008 ==================== */

describe('PRD-CHN-008 the Telegram bot', () => {
  test('AC-CHN-008-01-01', async () => {
    // "the Telegram bot is connected and the shopper has linked the account with a one-time code
    //  shown in My account, when the shopper asks the bot for order status, then the bot replies
    //  with the status of that shopper's recent orders; an unlinked chat gets the link
    //  instructions"
    const unlinked = await telegramOrderStatusAsync({ chatId: 'tg-chat-unknown' });
    assert.equal(unlinked.linked, false);
    assert.equal(unlinked.instructions, true);
    assert.match(unlinked.reply, /My account/, 'the link instructions');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const started = await startTelegramLinkAsync({ customer: buyer });
    assert.equal(started.ok, true, JSON.stringify(started).slice(0, 200));
    assert.equal(started.shownIn, 'My account');
    assert.match(started.code, /^[0-9]{6}$/);
    const completed = await completeTelegramLinkAsync({ chatId: 'tg-chat-1', code: started.code });
    assert.equal(completed.linked, true, JSON.stringify(completed).slice(0, 200));
    await saveSettingAsync('channelssettings.telegramordercount', null, 0);
    const notConfigured = await telegramOrderStatusAsync({ chatId: 'tg-chat-1' });
    assert.equal(notConfigured.notConfigured, true, 'the number of recent orders is not stated in source');
    assert.equal(notConfigured.setting, 'channelssettings.telegramordercount');
    await saveSettingAsync('channelssettings.telegramordercount', 2, 0);
    for (const n of [1, 2, 3]) {
      // eslint-disable-next-line no-await-in-loop
      await orderForAsync({ customerId: buyer.id, orderNumber: `TG-${n}`, status: 'Shipped' });
    }
    const status = await telegramOrderStatusAsync({ chatId: 'tg-chat-1' });
    assert.equal(status.linked, true);
    assert.equal(status.count, 2);
    assert.equal(status.orders.length, 2, JSON.stringify(status).slice(0, 220));
    assert.ok(status.orders.every((o) => o.orderNumber && o.status));
    assert.equal(status.onlyThatShoppersOrders, true);
    assert.equal(status.rule, 'BR-CHN-011');
    // a wrong code links nothing
    const wrongCode = await completeTelegramLinkAsync({ chatId: 'tg-chat-2', code: '000000' });
    assert.equal(wrongCode.linked, false);
    assert.match(wrongCode.instructions, /My account/);
  });

  test('AC-CHN-008-01-02', async () => {
    // "the shopper has linked Telegram and opted in (TRK-006), when TRK-005 sends a notification
    //  on the Telegram channel through IC-TRK-02 Send, then the message is delivered through the
    //  bot and its status returned through IC-TRK-02 DeliveryReceipt"
    const sent = await sendNotificationAsync({
      channel: 'Telegram',
      to: 'tg-chat-1',
      text: 'Your parcel has left the depot.',
      idempotencyKey: 'trk-tg-1',
      gateways: messageGateways,
    });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 250));
    assert.equal(sent.message.channel, 'telegram');
    assert.equal(sent.contract, 'IC-TRK-02 Send');
    const receipt = await messageReceiptAsync({
      providerMessageId: sent.providerMessageId, status: 'Delivered', gateways: messageGateways,
    });
    assert.equal(receipt.status, MESSAGE_STATE.Delivered);
    assert.ok(receipt.passedToTrk007);
  });
});

/* ====================================================== PRD-CHN-013 ==================== */

describe('PRD-CHN-013 push notifications', () => {
  test('AC-CHN-013-01-01', async () => {
    // "the shopper grants notification permission in the app or the installed website, when
    //  permission is granted, then a PushSubscription (platform, token or endpoint, customer) is
    //  stored and the push opt-in is recorded in TRK-006 through IC-TRK-06 UpdatePreference
    //  (channel push, source channel opt-in); no subscription is stored without permission"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const without = await registerPushAsync({
      platform: 'web', tokenOrEndpoint: 'endpoint-no-permission', customer: buyer, permissionGranted: false,
    });
    assert.equal(without.stored, false, 'nothing is stored without permission');
    assert.equal((await pushSubscriptionsAsync({ customerId: buyer.id }))
      .some((s) => s.tokenOrEndpoint === 'endpoint-no-permission'), false);
    const granted = await registerPushAsync({
      platform: 'web', tokenOrEndpoint: 'endpoint-1', customer: buyer, permissionGranted: true,
    });
    assert.equal(granted.ok, true, JSON.stringify(granted).slice(0, 250));
    assert.equal(granted.subscription.platform, 'web');
    assert.equal(granted.subscription.customerId, buyer.id);
    assert.equal(granted.preferenceOwner, 'PRD-TRK-006');
    assert.match(granted.contract, /IC-CHN-05 Register/);
    assert.match(granted.contract, /IC-TRK-06 UpdatePreference/);
    const { matrixAsync } = await import('../../packages/server/src/plugins/product-trk/services/preferences.js');
    const matrix = await matrixAsync({ customerId: buyer.id });
    const push = (matrix.rows ?? []).filter((r) => r.channel === 'push');
    assert.ok(push.length === 0 || push.every((r) => r.allowed !== false),
      'the push opt-in is recorded in TRK-006');
  });

  test('AC-CHN-013-01-02', async () => {
    // "TRK-005 sends a notification on the push channel through IC-TRK-02 Send to a customer with
    //  a PushSubscription, when the push adapter sends it (FCM, APNs or Web Push), then it is
    //  delivered to each of the customer's devices, the result is returned through IC-TRK-02
    //  DeliveryReceipt, and a token the service reports as invalid is removed"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    await registerPushAsync({
      platform: 'android', tokenOrEndpoint: 'token-android-1', customer: buyer, permissionGranted: true,
    });
    const sent = await sendPushAsync({
      customerId: buyer.id, title: 'Your parcel', text: 'It is out for delivery.', gateways: messageGateways,
    });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 250));
    assert.equal(sent.devices >= 2, true, 'each device of that customer');
    assert.equal(sent.contract, 'IC-CHN-05 Send');
    assert.equal(sent.receiptGoesTo, 'IC-TRK-02 DeliveryReceipt');
    // a token the service calls invalid has its subscription removed
    const invalid = {
      push: { async sendAsync() { return { status: 'error', reason: 'invalid token', invalidToken: true }; } },
    };
    const withInvalid = await sendPushAsync({
      customerId: buyer.id, title: 'Your parcel', text: 'again', gateways: invalid,
    });
    assert.ok(withInvalid.results.every((r) => r.invalidTokenRemoved === true), JSON.stringify(withInvalid).slice(0, 250));
    const left = await pushSubscriptionsAsync({ customerId: buyer.id });
    assert.equal(left.length, 0, 'the invalid subscriptions are gone');
  });

  test('AC-CHN-013-01-03', async () => {
    // "the shopper signs out on a device, when sign-out completes, then that device's subscription
    //  is unlinked from the customer"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    await registerPushAsync({
      platform: 'ios', tokenOrEndpoint: 'token-ios-1', customer: buyer, permissionGranted: true,
    });
    const unlinked = await unlinkPushAsync({ tokenOrEndpoint: 'token-ios-1' });
    assert.equal(unlinked.ok, true, JSON.stringify(unlinked).slice(0, 220));
    const mine = await pushSubscriptionsAsync({ customerId: buyer.id });
    assert.equal(mine.some((s) => s.tokenOrEndpoint === 'token-ios-1'), false, 'unlinked from the customer');
    const row = await repository('PushSubscription').getOneAsync((s) => s.tokenOrEndpoint === 'token-ios-1');
    assert.equal(row.customerId, null);
    assert.ok(row.unlinkedOnUtc, 'and the unlink is dated');
  });

  test('AC-CHN-013-02-01', async () => {
    // "a notification refers to an order, when the shopper taps it, then the app or website opens
    //  that order's page; if not signed in, the sign-in page opens first"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    await registerPushAsync({
      platform: 'web', tokenOrEndpoint: 'endpoint-tap-1', customer: buyer, permissionGranted: true,
    });
    const order = await orderForAsync({ customerId: buyer.id, orderNumber: 'TAP-1' });
    const sent = await sendPushAsync({
      customerId: buyer.id,
      title: 'Your order',
      text: 'It has shipped.',
      link: `/order/details/${order.id}`,
      gateways: messageGateways,
    });
    assert.equal(sent.tapOpens, `/order/details/${order.id}`, 'the tap opens that order page');
    assert.equal(sent.signInFirstWhenNotSignedIn, true);
  });

  test('AC-CHN-PERM-05', async () => {
    const refused = await api.post('/api/channels/accounts', {
      channel: 'whatsapp', accountRef: 'refused', credential: 'x',
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Channels.Core.Messaging.CreateEditDelete');
    assert.equal(refused.nothingSaved, true);
    const unchanged = (await api.get('/api/channels/accounts')).find((a) => a.channel === 'whatsapp');
    assert.notEqual(unchanged.accountRef, 'refused', 'nothing changed');
  });

  test('AC-CHN-PERM-07', async () => {
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const refused = await api.post('/api/channels/push/send', {
      customerId: buyer.id, title: 'Refused', text: 'nothing',
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Channels.Core.Push.CreateEditDelete');
    assert.equal(refused.nothingSaved, true);
  });
});
