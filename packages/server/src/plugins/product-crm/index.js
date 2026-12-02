// Product.CRM - Customer support and engagement
// Spec: docs/prd/modules/PRD-CRM.md (wave 5 Support)
// 15 features, 112 acceptance criteria. PRD-CRM-004 is held by WF-ENG and T-MISS (the Malawi Post
// Complaints and ADR Policy is not provided).
//
// The help desk and the chat are licensed plugins (P-2): the prototype builds the in-house
// equivalent behind the same adapter contracts, so replacing a plugin needs a new adapter and no
// change to the features that use it.

import { Router } from 'express';
import { answerFor, statusFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { registerEventCode } from '../product-trk/services/event-codes.js';
import {
  registerAttachmentContextAsync, registerDownloadRule, registerTicketAdapter,
  registerExtractViews, saveCategoryAsync, categoriesAsync, createTicketAsync, ticketsAsync,
  ticketAsync, messagesAsync, assignTicketAsync, changeStatusAsync, runAutoCloseTaskAsync,
  addMessageAsync, myTicketsAsync, ticketForCustomerAsync, mergeTicketsAsync, linkObjectAsync,
  linksAsync, openCaseFromTicketAsync, ticketHistoryAsync, runAcknowledgementTaskAsync,
  v01ChecklistAsync, TICKET_STATE, CHANNELS, PLUGIN_STATUS_FOR,
} from './services/tickets.js';
import {
  saveRoutingRuleAsync, routingRulesAsync, routeTicketAsync, saveSlaPolicyAsync,
  slaPoliciesAsync, registerSlaComponent, timersAsync, dueTimesForAsync, startTimerAsync,
  pauseTimerAsync, resumeTimerAsync, stopTimerAsync, saveEscalationLevelAsync,
  escalationMatrixAsync, escalateTicketAsync, runSlaTaskAsync, issueFormAsync, submitIssueAsync,
  TIMER_STATE, SUBJECT_TYPES, METRICS,
} from './services/routing.js';
import {
  saveCredentialAsync, mailboxConfiguredAsync, receiveInboundAsync, registerIntakeContract,
  runMailboxTaskAsync, logCallAsync, recordOutletQuestionAsync, replyOnChannelAsync,
  contactUsAsync, registerContactFilter, contactVendorAsync, myConversationsAsync,
  sendToCustomerAsync, chatWidgetAsync, receiveChatAsync, conversationalChannelsAsync,
  handOffFromChatbotAsync, secretKeyNames,
} from './services/intake.js';
import {
  searchCustomersAsync, view360Async, revealFieldAsync, nativeCustomerPageAsync,
  consentTrailAsync, assignAccountManagerAsync, myAccountManagerAsync, registerImpersonationRule,
  placeOnBehalfAsync,
} from './services/view360.js';
import {
  submitComplaintAsync, escalateToRegulatorAsync, openCaseFromComplaintAsync,
  sendRatingInvitationAsync, rateTicketAsync, ratingsAsync, dashboardAsync, complaintTrendAsync,
  saveEarlyWarningRuleAsync, runEarlyWarningTaskAsync, helpCentreAsync, submitArticleAsync,
  saveAnswerVersionAsync, decideAnswerVersionAsync, answersAsync, answerVersionsAsync,
  approvedAnswersAsync, registerAnswerContract, insertAnswerAsync, draftFromUnansweredAsync,
  answerHistoryAsync, saveIndicatorRuleAsync, runFraudIndicatorTaskAsync, enqueueRiskFlagAsync,
  runRiskFlagTaskAsync, referAsync, reviewReferralAsync, closeReferralAsync, referralsAsync,
  referralAsync, sendFeedbackInvitationAsync, submitFeedbackAsync, feedbackListAsync,
  recordFeedbackActionAsync, myFeedbackAsync, saveChannelAsync, channelDirectoryAsync,
  forumPostAsync, moderateForumPostAsync, saveForumGroupAsync, REFERRAL_STATE, ANSWER_STATE,
  FEEDBACK_STATE,
} from './services/analytics.js';

export default definePlugin({
  area: 'CRM',
  startupOrder: 3400,
  async install(ctx) {
    // the adapters and the contracts every other module calls
    registerTicketAdapter();
    registerExtractViews();
    registerIntakeContract();
    registerAnswerContract();
    registerSlaComponent();
    registerDownloadRule();
    registerContactFilter();
    registerImpersonationRule();
    await registerAttachmentContextAsync();

    for (const code of [
      'Ticket.Created', 'Ticket.StatusChanged', 'Ticket.Resolved', 'Support.Core.SlaBreached',
      'Support.Core.EarlyWarning', 'Support.Core.FraudReferral', 'Support.Core.AccountManagerAssigned',
    ]) {
      registerEventCode({
        code,
        owner: 'Product.CRM',
        feature: 'PRD-CRM-001',
        category: 'Support',
        defaultChannels: ['email'],
        content: { email: `${code}: %Ticket.Number%.` },
      });
    }

    declareSettingKeys({
      owner: 'Product.CRM',
      prefixes: ['crm.'],
      keys: [
        'commonsettings.subjectfieldoncontactusform',
        'captchasettings.showoncontactuspage',
        'vendorsettings.allowcustomerstocontactvendors',
        'privatemessagesettings.allowprivatemessages',
        'forumsettings.forumsenabled',
        'seosettings.customheadtags',
      ],
      secretKeys: secretKeyNames(),
    });

    // AC-CRM-010-01-02: a risk flag from PAY-018 only enqueues
    ctx.events.subscribe('Risk.Flagged', {
      area: 'CRM',
      feature: 'PRD-CRM-010',
      name: 'enqueue a fraud referral for a risk flag',
      fn: async (payload) => {
        await enqueueRiskFlagAsync({
          subjectType: payload?.subjectType ?? 'Customer',
          subjectId: payload?.subjectId ?? payload?.customerId ?? payload?.transactionId,
          reason: payload?.reason ?? null,
          storeId: payload?.storeId ?? 1,
        });
      },
    });
    // AC-CRM-011-01-01: a complete order invites feedback
    ctx.events.subscribe('OrderStatusChangedEvent:Complete', {
      area: 'CRM',
      feature: 'PRD-CRM-011',
      name: 'invite the shopper to say how it went',
      fn: async (payload) => {
        await sendFeedbackInvitationAsync({
          orderId: payload?.orderId ?? payload?.order?.id,
          storeId: payload?.storeId ?? 1,
          gateways: ctx.mocks ?? null,
        });
      },
    });

    const send = (fn) => async (req, res, next) => {
      try {
        const out = answerFor(await fn(req));
        res.status(statusFor(out)).json(out);
      } catch (err) { next(err); }
    };
    const who = (req) => currentCustomerAsync(req.sessionId);
    const files = (body) => ((body ?? {}).attachments ?? []).map((f) => ({
      fileName: f.fileName,
      contentType: f.contentType ?? null,
      bytes: Buffer.from(String(f.content ?? ''), 'utf8'),
    }));
    const r = Router();

    /* ---- PRD-CRM-001 and PRD-CRM-006: the tickets -------------------------------------- */
    r.get('/categories', send(async (req) => ({
      categories: await categoriesAsync({
        storeId: req.storeId ?? 1, issueTypesOnly: req.query.issueTypes === 'true',
      }),
    })));
    r.post('/categories', send(async (req) => saveCategoryAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/tickets', send(async (req) => ({
      tickets: await ticketsAsync({
        storeId: req.storeId ?? 1,
        status: req.query.status ?? null,
        category: req.query.category ?? null,
        department: req.query.department ?? null,
      }),
      states: TICKET_STATE,
      channels: CHANNELS,
      pluginStatusFor: PLUGIN_STATUS_FOR,
    })));
    r.post('/tickets', send(async (req) => createTicketAsync({
      ...(req.body ?? {}),
      attachments: files(req.body),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.get('/tickets/:id', send(async (req) => ({
      ticket: await ticketAsync(req.params.id),
      messages: await messagesAsync(req.params.id),
      links: await linksAsync(req.params.id),
      dueTimes: await dueTimesForAsync({
        subjectType: 'Ticket', subjectId: req.params.id, storeId: req.storeId ?? 1,
      }),
    })));
    r.get('/tickets/:id/history', send(async (req) => ticketHistoryAsync({
      ticketId: req.params.id, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/tickets/assign', send(async (req) => assignTicketAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.post('/tickets/status', send(async (req) => changeStatusAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.post('/tickets/messages', send(async (req) => addMessageAsync({
      ...(req.body ?? {}),
      attachments: files(req.body),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.post('/tickets/merge', send(async (req) => mergeTicketsAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/tickets/link', send(async (req) => linkObjectAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/tickets/open-case', send(async (req) => openCaseFromTicketAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/tickets/reply-on-channel', send(async (req) => replyOnChannelAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.get('/my-tickets', send(async (req) => myTicketsAsync({
      customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/my-tickets/:number', send(async (req) => ticketForCustomerAsync({
      number: req.params.number, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/acknowledgement-task', send(async (req) => runAcknowledgementTaskAsync({
      storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.post('/auto-close-task', send(async (req) => runAutoCloseTaskAsync({
      storeId: req.storeId ?? 1,
    })));
    r.get('/v01-checklist', send(async () => v01ChecklistAsync()));

    /* ---- PRD-CRM-002, 008, 009: the intake --------------------------------------------- */
    r.get('/mailbox', send(async (req) => mailboxConfiguredAsync({ storeId: req.storeId ?? 1 })));
    r.post('/credentials', send(async (req) => saveCredentialAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/inbound', send(async (req) => receiveInboundAsync({
      ...(req.body ?? {}),
      attachments: files(req.body),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.post('/mailbox-task', send(async (req) => runMailboxTaskAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.post('/calls', send(async (req) => logCallAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.post('/outlet-questions', send(async (req) => recordOutletQuestionAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.post('/contact-us', send(async (req) => contactUsAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.post('/contact-vendor', send(async (req) => contactVendorAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.get('/my-conversations', send(async (req) => myConversationsAsync({
      customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/send-to-customer', send(async (req) => sendToCustomerAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.get('/chat-widget', send(async (req) => chatWidgetAsync({
      customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/chat', send(async (req) => receiveChatAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.get('/conversational-channels', send(async (req) => conversationalChannelsAsync({
      storeId: req.storeId ?? 1,
    })));
    r.post('/chatbot-hand-off', send(async (req) => handOffFromChatbotAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));

    /* ---- PRD-CRM-003 and PRD-CRM-015: the 360 view and the account managers ----------- */
    r.get('/customers', send(async (req) => searchCustomersAsync({
      term: req.query.term ?? null, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/customers/:id', send(async (req) => view360Async({
      customerId: req.params.id, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/customers/reveal', send(async (req) => revealFieldAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/customers/:id/consent', send(async (req) => consentTrailAsync({
      customerId: req.params.id, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/native-customer-page', send(async (req) => nativeCustomerPageAsync({
      customer: await who(req),
    })));
    r.post('/account-managers', send(async (req) => assignAccountManagerAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.get('/my-account-manager', send(async (req) => myAccountManagerAsync({
      customer: await who(req),
    })));
    r.post('/place-on-behalf', send(async (req) => placeOnBehalfAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));

    /* ---- PRD-CRM-014: the routing, the service levels and the issue form -------------- */
    r.get('/routing-rules', send(async (req) => ({
      rules: await routingRulesAsync({ storeId: req.storeId ?? 1 }),
    })));
    r.post('/routing-rules', send(async (req) => saveRoutingRuleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/route', send(async (req) => routeTicketAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.get('/sla-policies', send(async (req) => ({
      policies: await slaPoliciesAsync({
        storeId: req.storeId ?? 1, subjectType: req.query.subjectType ?? null,
      }),
      subjectTypes: SUBJECT_TYPES,
      metrics: METRICS,
    })));
    r.post('/sla-policies', send(async (req) => saveSlaPolicyAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/timers', send(async (req) => ({
      timers: await timersAsync({
        subjectType: req.query.subjectType ?? null,
        subjectId: req.query.subjectId ?? null,
        storeId: req.storeId ?? 1,
      }),
      states: TIMER_STATE,
    })));
    r.post('/timers/start', send(async (req) => startTimerAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.post('/timers/pause', send(async (req) => pauseTimerAsync({ ...(req.body ?? {}) })));
    r.post('/timers/resume', send(async (req) => resumeTimerAsync({ ...(req.body ?? {}) })));
    r.post('/timers/stop', send(async (req) => stopTimerAsync({ ...(req.body ?? {}) })));
    r.post('/sla-task', send(async (req) => runSlaTaskAsync({
      storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.get('/escalation-matrix', send(async (req) => ({
      levels: await escalationMatrixAsync({ storeId: req.storeId ?? 1 }),
    })));
    r.post('/escalation-matrix', send(async (req) => saveEscalationLevelAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/tickets/escalate', send(async (req) => escalateTicketAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.get('/issue-form/:orderNumber', send(async (req) => issueFormAsync({
      orderNumber: req.params.orderNumber, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/issues', send(async (req) => submitIssueAsync({
      ...(req.body ?? {}),
      attachments: files(req.body),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));

    /* ---- PRD-CRM-004, 005, 007, 010, 011, 012, 013 ------------------------------------- */
    r.post('/complaints', send(async (req) => submitComplaintAsync({
      ...(req.body ?? {}),
      attachments: files(req.body),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.post('/complaints/regulator', send(async (req) => escalateToRegulatorAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/complaints/open-case', send(async (req) => openCaseFromComplaintAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/ratings', send(async (req) => rateTicketAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/ratings', send(async (req) => ({
      ratings: await ratingsAsync({ storeId: req.storeId ?? 1 }),
    })));
    r.get('/dashboard', send(async (req) => dashboardAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      channel: req.query.channel ?? null,
      category: req.query.category ?? null,
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.get('/complaint-trend', send(async (req) => complaintTrendAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.post('/early-warning-rules', send(async (req) => saveEarlyWarningRuleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/early-warning-task', send(async (req) => runEarlyWarningTaskAsync({
      storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.get('/help-centre', send(async (req) => helpCentreAsync({
      keyword: req.query.keyword ?? null,
      language: req.query.language ?? null,
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.post('/articles', send(async (req) => submitArticleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/answers', send(async (req) => (req.query.approved === 'true'
      ? approvedAnswersAsync({
        language: req.query.language ?? null,
        category: req.query.category ?? null,
        keyword: req.query.keyword ?? null,
        storeId: req.storeId ?? 1,
      })
      : { answers: await answersAsync({ storeId: req.storeId ?? 1 }), states: ANSWER_STATE })));
    r.post('/answers', send(async (req) => saveAnswerVersionAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/answers/decide', send(async (req) => decideAnswerVersionAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.get('/answers/:id/history', send(async (req) => answerHistoryAsync({
      answerId: req.params.id, customer: await who(req),
    })));
    r.post('/answers/insert', send(async (req) => insertAnswerAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.post('/answers/from-unanswered', send(async (req) => draftFromUnansweredAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/referrals', send(async (req) => ({
      referrals: await referralsAsync({
        storeId: req.storeId ?? 1, status: req.query.status ?? null,
      }),
      states: REFERRAL_STATE,
    })));
    r.get('/referrals/:id', send(async (req) => referralAsync({
      referralId: req.params.id, customer: await who(req),
    })));
    r.post('/referrals', send(async (req) => referAsync({
      ...(req.body ?? {}),
      customer: await who(req),
      storeId: req.storeId ?? 1,
      gateways: ctx.mocks ?? null,
    })));
    r.post('/referrals/review', send(async (req) => reviewReferralAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/referrals/close', send(async (req) => closeReferralAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/indicator-rules', send(async (req) => saveIndicatorRuleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/fraud-indicator-task', send(async (req) => runFraudIndicatorTaskAsync({
      storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.post('/risk-flag-task', send(async (req) => runRiskFlagTaskAsync({
      storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.post('/feedback', send(async (req) => submitFeedbackAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/feedback', send(async (req) => feedbackListAsync({
      type: req.query.type ?? null,
      rating: req.query.rating ?? null,
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.post('/feedback/action', send(async (req) => recordFeedbackActionAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/my-feedback', send(async (req) => myFeedbackAsync({
      customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/feedback-invitation', send(async (req) => sendFeedbackInvitationAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1, gateways: ctx.mocks ?? null,
    })));
    r.get('/channels', send(async (req) => channelDirectoryAsync({ storeId: req.storeId ?? 1 })));
    r.post('/channels', send(async (req) => saveChannelAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/forum-posts', send(async (req) => forumPostAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/forum-posts/moderate', send(async (req) => moderateForumPostAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/forum-groups', send(async (req) => saveForumGroupAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));

    ctx.addRouter('/api/support', r);
    ctx.declare({
      built: true,
      owns: [
        'PRD-CRM-001', 'PRD-CRM-002', 'PRD-CRM-003', 'PRD-CRM-004', 'PRD-CRM-005',
        'PRD-CRM-006', 'PRD-CRM-007', 'PRD-CRM-008', 'PRD-CRM-009', 'PRD-CRM-010',
        'PRD-CRM-011', 'PRD-CRM-012', 'PRD-CRM-013', 'PRD-CRM-014', 'PRD-CRM-015',
      ],
      note: 'the help desk behind its adapter (IC-CRM-01), the intake of every channel (IC-CRM-04), the 360-degree view with its masking, the complaints, the service-level component the other modules use (IC-CRM-03), the knowledge base and its approved answers (IC-CRM-02), the fraud referrals, the feedback, the channel directory, the forums and the account managers',
    });
  },
});
