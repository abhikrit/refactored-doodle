// Product.CHN - Channels: the ways a shopper reaches this shop other than a desktop browser.
//
// Spec: docs/prd/modules/PRD-CHN.md. 13 features, 72 acceptance criteria. CHN-001 is a licensed
// product (M-19, PAID-STUB) and CHN-010 is held by FG-06; the USSD gateway, the IVR platform, the
// SMS aggregator, the WhatsApp Business Platform, WeChat, Telegram and the push services are
// external systems the source does not name, so each is a mock behind its adapter (decision P-3).
//
// CHN owns no override and no action filter. BR-CHN-010: TRK-005 decides what is sent, to whom and
// on which channel, and a CHN adapter only delivers and reports through IC-TRK-02; CHN registers
// no IWorkflowMessageService override and the bundled Misc.Brevo plugin must not be installed.
// BR-CHN-020: TRK-006 is the single store of channel preferences and opt-outs. An order placed
// from USSD goes through the one IOrderProcessingService the CHK-003 override owns, and an upload
// is checked only by ADM-008 (SINGLE-FILTER).

import { Router } from 'express';
import { answerFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { authorizeAsync } from '../../core/permissions.js';
import { messageGateways } from '@product/mocks';
import { registerUploadContextAsync } from '../product-adm/services/uploads.js';
import {
  declareChnKeys, registerChnPackValidation, keyCatalogueAsync, notStatedInSource,
} from './services/keys.js';
import { registerEventCodes, CHN_EVENT_CODES } from './services/notify.js';
import {
  saveSmsProviderAsync, smsProvidersAsync, configurationCheckAsync, queueSmsAsync,
  sendQueuedAsync, deliveryReceiptAsync, inboundSmsAsync, inboundAsync, queueAsync,
  registerSmsAdapter, smsCapabilities, quietHoursAsync, SMS_STATE, SMS_PURPOSE,
  SMS_VIEW, SMS_MANAGE, denied,
} from './services/sms.js';
import {
  saveAccountAsync, accountsAsync, sendNotificationAsync, messageReceiptAsync,
  inboundMessageAsync, sendReplyAsync, messagesAsync, moduleEventsAsync,
  startTelegramLinkAsync, completeTelegramLinkAsync, telegramOrderStatusAsync, linksAsync,
  registerPushAsync, sendPushAsync, unlinkPushAsync, pushSubscriptionsAsync,
  registerMessagingAdapter, registerPushAdapter, messagingCapabilities,
  MESSAGE_STATE, CHANNELS, INBOUND_MEDIA_CONTEXT, FIELD_PHOTO_CONTEXT,
  MESSAGING_MANAGE, PUSH_MANAGE,
} from './services/messaging.js';
import {
  saveMenuAsync, menusAsync, ussdRequestAsync, endSessionAsync, sessionsAsync,
  requestUssdPaymentAsync, ivrRequestAsync, voiceNotificationAsync,
  registerUssdEndpoint, registerIvrEndpoint, SESSION_STATE,
} from './services/voice.js';
import {
  manifestAsync, savePwaSettingsAsync, lightModeAsync, pageWeightTargetAsync, offlineResponse,
  cacheDecision, mobileAppStateAsync, appPaymentMethodsAsync, appHomeContentAsync,
  socialSignInAsync, socialSettingsAsync, saveSocialSettingsAsync, externalAuthenticationAsync,
  featureEnabledAsync, MANIFEST_FIELDS, CACHEABLE, NEVER_CACHED,
} from './services/web.js';
import {
  saveNetworkAsync, networksAsync, addMemberAsync, membersAsync, setMemberStateAsync,
  attributionAsync, saveCommissionRuleAsync, commissionRulesAsync, commissionsAsync,
  enqueueAccrualAsync, runCommissionTaskAsync, reverseCommissionAsync, payCommissionAsync,
  receiveAgentTransactionsAsync, transactionExceptionsAsync, syncFieldRecordsAsync,
  fieldRecordsAsync, registerFieldSync, MEMBER_STATE, COMMISSION_STATE,
  AGENTS_VIEW, AGENTS_MANAGE,
} from './services/agents.js';

const CHN_FEATURES = [
  'PRD-CHN-001', 'PRD-CHN-002', 'PRD-CHN-003', 'PRD-CHN-004', 'PRD-CHN-005', 'PRD-CHN-006',
  'PRD-CHN-007', 'PRD-CHN-008', 'PRD-CHN-009', 'PRD-CHN-010', 'PRD-CHN-011', 'PRD-CHN-012',
  'PRD-CHN-013',
];
const HELD = {
  'PRD-CHN-001': ['M-19', 'PAID-STUB'],
  'PRD-CHN-010': ['FG-06'],
};

export default definePlugin({
  area: 'CHN',
  startupOrder: 3700,
  async install(ctx) {
    /* ---------------------------------------- the adapters CHN owns ------------------- */
    registerSmsAdapter({ gateways: messageGateways });        // IC-CHN-01
    registerUssdEndpoint();                                    // IC-CHN-02
    registerIvrEndpoint({ gateways: messageGateways });        // IC-CHN-03
    registerMessagingAdapter({ gateways: messageGateways });   // IC-CHN-04
    registerPushAdapter({ gateways: messageGateways });        // IC-CHN-05
    registerFieldSync();                                       // IC-CHN-06

    /* ---------------------------------------- the ADM-008 upload contexts ------------ */
    // SINGLE-FILTER: ADM-008 owns the policy; CHN only names the two contexts it needs
    await registerUploadContextAsync({
      code: INBOUND_MEDIA_CONTEXT,
      owningFeature: 'PRD-CHN-006',
      ownEndpoint: true,
      coveredActions: ['CHN inbound message handler'],
      allowedExtensions: ['jpg', 'jpeg', 'png', 'pdf'],
      maxSizeKb: 5120,
      scanEnabled: true,
      failMode: 'reject',
    });
    await registerUploadContextAsync({
      code: FIELD_PHOTO_CONTEXT,
      owningFeature: 'PRD-CHN-010',
      ownEndpoint: true,
      coveredActions: ['CHN field app sync'],
      allowedExtensions: ['jpg', 'jpeg', 'png'],
      maxSizeKb: 8192,
      scanEnabled: true,
      failMode: 'reject',
    });

    /* ---------------------------------------- the key catalogue (BR-CHN-003) --------- */
    declareChnKeys();
    registerChnPackValidation();
    registerEventCodes();

    /* ---------------------------------------- the consumers ------------------------- */
    // L1 section 6.2 principle 8: a consumer only notifies or enqueues.
    const consumer = (eventName, feature, name, fn) => ctx.events.subscribe(eventName, {
      area: 'CHN', feature, name, fn,
    });
    consumer('OrderPaidEvent', 'PRD-CHN-009', 'enqueue the agent commission accrual', async (payload) => {
      await enqueueAccrualAsync({
        orderId: payload?.orderId ?? payload?.order?.id, storeId: payload?.storeId ?? 1,
      });
    });
    consumer('OrderRefundedEvent', 'PRD-CHN-009', 'reverse the agent commission in proportion to the refund', async (payload) => {
      await reverseCommissionAsync({
        orderId: payload?.orderId ?? payload?.order?.id,
        refundedAmount: payload?.amount ?? 0,
        storeId: payload?.storeId ?? 1,
      });
    });

    const r = Router();
    const send = (fn) => async (req, res, next) => {
      // answerFor: a refusal buried inside an answer becomes the answer, never a stand-in for a list
      try { res.json(answerFor(await fn(req))); } catch (err) { next(err); }
    };

    /* ------------------------------------------- PRD-CHN-005 and 012 SMS ----------- */
    r.get('/sms/providers', send(() => smsProvidersAsync()));
    r.post('/sms/providers', send((req) => saveSmsProviderAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/sms/configuration-check', send((req) => configurationCheckAsync({ storeId: req.storeId })));
    r.post('/sms/queue', send((req) => queueSmsAsync({ ...req.body, storeId: req.storeId })));
    r.post('/sms/send', send((req) => sendQueuedAsync({
      queuedSmsId: req.body?.queuedSmsId, gateways: messageGateways, storeId: req.storeId,
    })));
    r.post('/sms/receipt', send((req) => deliveryReceiptAsync({ ...req.body, gateways: messageGateways })));
    r.post('/sms/inbound', send((req) => inboundSmsAsync({
      ...req.body, gateways: messageGateways, storeId: req.storeId,
    })));
    r.get('/sms/inbound', send(async (req) => (await authorizeAsync(SMS_VIEW, req.actor)
      ? inboundAsync({ from: req.query.from ?? null })
      : denied(SMS_VIEW))));
    r.get('/sms/queue', send(async (req) => (await authorizeAsync(SMS_VIEW, req.actor)
      ? queueAsync({ status: req.query.status ?? null, to: req.query.to ?? null })
      : denied(SMS_VIEW))));
    r.get('/sms/capabilities', send(() => ({ ok: true, ...smsCapabilities() })));
    r.get('/sms/quiet-hours', send(async (req) => (await authorizeAsync(SMS_VIEW, req.actor)
      ? quietHoursAsync({ storeId: req.storeId })
      : denied(SMS_VIEW))));

    /* ------------------------------------------- PRD-CHN-006, 007, 008, 013 -------- */
    r.get('/accounts', send(() => accountsAsync()));
    r.post('/accounts', send((req) => saveAccountAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/messages/send', send((req) => sendNotificationAsync({
      ...req.body, gateways: messageGateways, storeId: req.storeId,
    })));
    r.post('/messages/receipt', send((req) => messageReceiptAsync({ ...req.body, gateways: messageGateways })));
    r.post('/messages/inbound', send((req) => inboundMessageAsync({ ...req.body, storeId: req.storeId })));
    r.post('/messages/reply', send((req) => sendReplyAsync({
      ...req.body, gateways: messageGateways, storeId: req.storeId,
    })));
    r.get('/messages', send((req) => messagesAsync({
      channel: req.query.channel ?? null,
      direction: req.query.direction ?? null,
      status: req.query.status ?? null,
    })));
    r.get('/events', send((req) => moduleEventsAsync({ name: req.query.name ?? null })));
    r.post('/telegram/link/start', send((req) => startTelegramLinkAsync({ customer: req.actor, storeId: req.storeId })));
    r.post('/telegram/link/complete', send((req) => completeTelegramLinkAsync({ ...req.body, storeId: req.storeId })));
    r.get('/telegram/orders', send((req) => telegramOrderStatusAsync({
      chatId: req.query.chatId, storeId: req.storeId,
    })));
    r.get('/links', send((req) => linksAsync({ channel: req.query.channel ?? null })));
    r.post('/push/register', send((req) => registerPushAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    // AC-CHN-PERM-07: the administrator-side push function is guarded by the push permission; the
    // TRK-005 channel adapter reaches sendPushAsync in process, not through this route
    r.post('/push/send', send(async (req) => (await authorizeAsync(PUSH_MANAGE, req.actor)
      ? sendPushAsync({ ...req.body, gateways: messageGateways, storeId: req.storeId })
      : denied(PUSH_MANAGE))));
    r.post('/push/unlink', send((req) => unlinkPushAsync({ ...req.body })));
    r.get('/push/subscriptions', send((req) => pushSubscriptionsAsync({
      customerId: req.query.customerId ?? req.actor?.id ?? null,
    })));
    r.get('/messages/capabilities', send(() => ({ ok: true, channels: messagingCapabilities() })));

    /* ------------------------------------------- PRD-CHN-003 and 004 --------------- */
    r.get('/menus', send((req) => menusAsync({ channel: req.query.channel ?? null })));
    r.post('/menus', send((req) => saveMenuAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/ussd/session', send((req) => ussdRequestAsync({ ...req.body, storeId: req.storeId })));
    r.post('/ussd/end', send((req) => endSessionAsync({ ...req.body })));
    r.get('/ussd/sessions', send((req) => sessionsAsync({ status: req.query.status ?? null })));
    r.post('/ussd/payment', send((req) => requestUssdPaymentAsync({ ...req.body, storeId: req.storeId })));
    r.post('/ivr/call', send((req) => ivrRequestAsync({ ...req.body, storeId: req.storeId })));
    r.post('/ivr/notification', send((req) => voiceNotificationAsync({
      ...req.body, gateways: messageGateways, storeId: req.storeId,
    })));

    /* ------------------------------------------- PRD-CHN-002, 001, 011 ------------- */
    r.get('/pwa/manifest', send((req) => manifestAsync({ storeId: req.storeId })));
    r.post('/pwa/settings', send((req) => savePwaSettingsAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/pwa/light-mode', send((req) => lightModeAsync({ storeId: req.storeId })));
    r.get('/pwa/page-weight', send((req) => pageWeightTargetAsync({ storeId: req.storeId })));
    r.get('/pwa/offline', send((req) => offlineResponse({
      pageKind: req.query.pageKind ?? 'catalogue page',
      cached: req.query.cached === 'true',
      action: req.query.action ?? null,
    })));
    r.get('/pwa/cache-decision', send((req) => cacheDecision({ pageKind: req.query.pageKind })));
    r.get('/app/state', send((req) => mobileAppStateAsync({ storeId: req.storeId })));
    r.get('/app/payment-methods', send((req) => appPaymentMethodsAsync({ storeId: req.storeId })));
    r.get('/app/home-content', send((req) => appHomeContentAsync({ storeId: req.storeId })));
    r.get('/social/sign-in', send((req) => socialSignInAsync({ storeId: req.storeId })));
    r.get('/social/settings', send((req) => socialSettingsAsync({ customer: req.actor, storeId: req.storeId })));
    r.post('/social/settings', send((req) => saveSocialSettingsAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/social/external-authentication', send((req) => externalAuthenticationAsync({ customer: req.actor, storeId: req.storeId })));

    /* ------------------------------------------- PRD-CHN-009 and 010 -------------- */
    // AC-CHN-PERM-08: every agent-network read is guarded by Channels.Core.Agents.View
    const agentsView = (fn) => send(async (req) => (await authorizeAsync(AGENTS_VIEW, req.actor)
      ? fn(req)
      : denied(AGENTS_VIEW)));
    r.get('/agents/networks', agentsView(() => networksAsync()));
    r.post('/agents/networks', send((req) => saveNetworkAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/agents/members', agentsView((req) => membersAsync({
      networkId: req.query.networkId ?? null, status: req.query.status ?? null,
    })));
    r.post('/agents/members', send((req) => addMemberAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/agents/members/state', send((req) => setMemberStateAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/agents/attribution', agentsView((req) => attributionAsync({
      orderId: Number(req.query.orderId), storeId: req.storeId,
    })));
    r.get('/agents/rules', agentsView((req) => commissionRulesAsync({ networkId: req.query.networkId ?? null })));
    r.post('/agents/rules', send((req) => saveCommissionRuleAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/agents/commissions', agentsView((req) => commissionsAsync({
      memberId: req.query.memberId ?? null, status: req.query.status ?? null,
    })));
    r.post('/agents/commissions/run', send((req) => runCommissionTaskAsync({ storeId: req.storeId })));
    r.post('/agents/commissions/pay', send((req) => payCommissionAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/agents/transactions', send((req) => receiveAgentTransactionsAsync({ ...req.body, storeId: req.storeId })));
    r.get('/agents/exceptions', agentsView(() => transactionExceptionsAsync()));
    r.post('/field/sync', send((req) => syncFieldRecordsAsync({ ...req.body, storeId: req.storeId })));
    r.get('/field/records', agentsView((req) => fieldRecordsAsync({
      agentCustomerId: req.query.agentCustomerId ?? null,
    })));

    /* ------------------------------------------- the module's own facts ---------- */
    r.get('/keys', send(() => keyCatalogueAsync()));
    r.get('/states', send(() => ({
      ok: true,
      'SM-CHN-01': { states: Object.values(SMS_STATE), purposes: Object.values(SMS_PURPOSE) },
      'SM-CHN-02': { states: Object.values(MESSAGE_STATE), channels: CHANNELS },
      'SM-CHN-03': { states: Object.values(MEMBER_STATE) },
      'SM-CHN-04': { states: Object.values(COMMISSION_STATE) },
      'SM-CHN-05': { states: Object.values(SESSION_STATE) },
      manifestFields: MANIFEST_FIELDS,
      cacheable: CACHEABLE,
      neverCached: NEVER_CACHED,
      uploadContexts: [INBOUND_MEDIA_CONTEXT, FIELD_PHOTO_CONTEXT],
      eventCodes: CHN_EVENT_CODES.map((e) => e.code),
      notStatedInSource: notStatedInSource(),
      preferenceOwner: 'PRD-TRK-006',
      notificationOwner: 'PRD-TRK-005',
    })));

    ctx.addRouter('/api/channels', r);

    ctx.declare({
      built: true,
      owns: CHN_FEATURES,
      builtFeatures: CHN_FEATURES,
      heldBy: ['M-19', 'PAID-STUB', 'FG-06'],
      heldFeatures: HELD,
      label: 'Prototype default - decision PAID-STUB pending',
      note: 'an installable low-bandwidth website whose service worker caches only public pages, a USSD menu that can place an order through the one order service, an IVR line, an SMS channel with commands and keyword opt-outs that TRK-006 keeps, WhatsApp, WeChat and Telegram with inbound routing to the chatbot or the live chat console, push with device subscriptions, agent networks whose commissions follow the CHK-013 attribution, and an offline field app that syncs once per record - every provider is a mock, because the source names none',
    });
  },
});
