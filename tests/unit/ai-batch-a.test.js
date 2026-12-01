// PRD-AI-003 the assistant and PRD-AI-010 AI governance.
// One test per acceptance criterion, named by the AC ID.
//
// The assistant answers only from the approved answers of CRM-007, read through IC-CRM-02, and
// from published topics; it never states order data it did not read from the order service, and it
// says it has no answer rather than guess (BR-AI-001). The language-model provider is a mock that
// answers from the excerpts it is given and nothing else (decision P-3).

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { mockRegistry, setMockHealth } from '../../packages/mocks/src/index.js';
import { providers } from '../../packages/server/src/core/providers.js';
import {
  startConversationAsync, askAsync, orderQuestionAsync, handOffAsync, answerSourcesAsync,
  closeIdleConversationsAsync, closeConversationAsync, answerInboundAsync, widgetStateAsync,
  transcriptAsync, CONVERSATION_STATE,
} from '../../packages/server/src/plugins/product-ai/services/chatbot.js';
import {
  registerAsync, saveRegisterEntryAsync, linkBiasReportAsync, aiUseLogAsync, sendingAllowedAsync,
  SCORING_FEATURES,
} from '../../packages/server/src/plugins/product-ai/services/governance.js';
import {
  saveAnswerVersionAsync, decideAnswerVersionAsync,
} from '../../packages/server/src/plugins/product-crm/services/analytics.js';

let api;
let admin;

const now = () => new Date().toISOString();

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 10; n += 1) {
    await saveSettingAsync(`productfeature.prd-ai-${String(n).padStart(3, '0')}`, true, 0);
  }
  await saveSettingAsync('aisettings.chatbotchannels', ['web', 'whatsapp'], 0);
  await saveSettingAsync('aisettings.chatbotsources', ['approved answers', 'published topics'], 0);
  await saveSettingAsync('aisettings.handofffailurecount', 2, 0);
  admin = await api.actorAsync(SESSIONS.admin);
  setMockHealth('Ai.LanguageModel', 'healthy');
});
after(() => {
  setMockHealth('Ai.LanguageModel', 'healthy');
  api?.stop();
});

/**
 * An approved CRM-007 answer, through CRM's own two-person flow: the author writes the draft and a
 * support manager, who holds Support.Core.Knowledge.Approve, approves it.
 */
const supportManagerAsync = () => repository('Customer')
  .getOneAsync((c) => c.email === 'support.manager@example.com');

async function approvedAnswerAsync({ title, body, language = null }) {
  const support = await api.actorAsync(SESSIONS.support);
  const draft = await saveAnswerVersionAsync({
    title, body, language, category: 'Delivery', customer: support,
  });
  assert.equal(draft.ok, true, JSON.stringify(draft).slice(0, 200));
  const manager = await supportManagerAsync();
  assert.ok(manager, 'the seed has a support manager');
  const decided = await decideAnswerVersionAsync({
    versionId: draft.versionId, decision: 'approve', customer: manager,
  });
  assert.equal(decided.ok, true, JSON.stringify(decided).slice(0, 200));
  return { answer: draft.answer, version: draft.version };
}

/* ====================================================== PRD-AI-003 ==================== */

describe('PRD-AI-003 the assistant', () => {
  test('AC-AI-003-01-01', async () => {
    // "the chatbot is enabled for the web widget (IWidgetPlugin in zone
    //  body_end_html_tag_before), when a shopper asks a question that matches an approved
    //  ready-made answer returned by IC-CRM-02 GetApprovedAnswers (CRM-007), then the assistant
    //  answers with that approved version; draft or unapproved versions are never used"
    const widget = await widgetStateAsync({ storeId: 1 });
    assert.equal(widget.enabled, true);
    assert.equal(widget.widgetZone, 'body_end_html_tag_before');
    assert.equal(widget.rendered, true);
    await approvedAnswerAsync({
      title: 'How long does delivery take',
      body: 'Delivery inside Blantyre takes two working days.',
    });
    // a draft that is never approved, which the assistant must not use
    const support = await api.actorAsync(SESSIONS.support);
    await saveAnswerVersionAsync({
      title: 'Delivery promise draft',
      body: 'Delivery takes nine days and this text is a draft.',
      category: 'Delivery',
      customer: support,
    });
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    assert.equal(started.ok, true, JSON.stringify(started).slice(0, 200));
    const answer = await askAsync({
      conversationId: started.conversation.id,
      question: 'How long does delivery take in Blantyre?',
      gateways: mockRegistry,
    });
    assert.equal(answer.answered, true, JSON.stringify(answer).slice(0, 250));
    assert.equal(answer.fromApprovedAnswer, true);
    assert.equal(answer.approvedVersionOnly, true);
    assert.equal(answer.draftsUsed, false, 'a draft version is never used');
    assert.match(answer.reply.text, /two working days/);
    assert.equal(answer.contract, 'IC-CRM-02');
    assert.equal(answer.rule, 'BR-AI-001');
    // the contract itself returns approved versions only
    const [crm] = providers('IC-CRM-02');
    const fromContract = await crm.fn({ operation: 'GetApprovedAnswers', storeId: 1 });
    assert.equal(fromContract.draftsIncluded, false);
    assert.equal(fromContract.answers.some((a) => /this text is a draft/.test(a.text ?? a.body ?? '')), false);
  });

  test('AC-AI-003-01-02', async () => {
    // "the CHN-006 routing setting sends WhatsApp messages to the chatbot first, when a shopper
    //  sends the same question on WhatsApp, then the same approved answer is sent on WhatsApp
    //  through IC-CHN-04 SendReply, outside TRK-005 as a conversational reply; SendReply sends
    //  nothing when IC-TRK-06 CheckAllowed answers Blocked for that sender"
    await api.post('/api/channels/accounts', {
      channel: 'whatsapp', accountRef: 'whatsapp-account', credential: 'a token', chatRoutingOn: true,
    });
    await saveSettingAsync('channelssettings.chatbotchannels', ['whatsapp'], 0);
    const onWhatsApp = await answerInboundAsync({
      channel: 'whatsapp',
      sender: '+265991000301',
      text: 'How long does delivery take in Blantyre?',
      gateways: mockRegistry,
      storeId: 1,
    });
    assert.equal(onWhatsApp.answered, true, JSON.stringify(onWhatsApp).slice(0, 250));
    assert.equal(onWhatsApp.fromApprovedAnswer, true);
    assert.match(onWhatsApp.reply.text, /two working days/);
    assert.equal(onWhatsApp.replySent, true, JSON.stringify(onWhatsApp.delivery).slice(0, 300));
    assert.equal(onWhatsApp.outsideTrk005, true);
    assert.equal(onWhatsApp.contract, 'IC-CHN-04 SendReply');
    assert.equal(onWhatsApp.decision, 'MSG-ROUTE');
    // an opted-out sender gets nothing
    const { updatePreferenceAsync } = await import('../../packages/server/src/plugins/product-trk/services/preferences.js');
    await updatePreferenceAsync({
      phone: '+265991000302', channel: 'whatsapp', allCategories: true, allowed: false, source: 'keyword',
    });
    const blocked = await answerInboundAsync({
      channel: 'whatsapp',
      sender: '+265991000302',
      text: 'How long does delivery take in Blantyre?',
      gateways: mockRegistry,
      storeId: 1,
    });
    assert.equal(blocked.replySent, false, 'nothing is sent');
    assert.equal(blocked.blockedByOptOut, true);
  });

  test('AC-AI-003-01-03', async () => {
    // "a question matches no scripted response and the language-model answer option is on, when
    //  the shopper asks it, then the assistant answers only from approved answers read through
    //  IC-CRM-02 and published topics, through the configured provider; if no approved content
    //  supports an answer it replies Ai.BotNoAnswer and offers a person"
    await saveSettingAsync('aisettings.languagemodelanswers', true, 0);
    await repository('Topic').insertAsync({
      systemName: 'ReturnsPolicy',
      title: 'Returns',
      body: 'You can return a parcel at any post office within fourteen days.',
      published: true,
      storeId: 1,
    });
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    const grounded = await askAsync({
      conversationId: started.conversation.id,
      question: 'Where can I return a parcel?',
      gateways: mockRegistry,
    });
    assert.equal(grounded.answered, true, JSON.stringify(grounded).slice(0, 250));
    assert.equal(grounded.groundedInApprovedContent, true);
    assert.match(grounded.reply.text, /post office/);
    assert.equal(grounded.contract, 'IC-AI-01');
    assert.equal(grounded.rule, 'BR-AI-001');
    // nothing in the approved content touches this, so the assistant says so
    const noAnswer = await askAsync({
      conversationId: started.conversation.id,
      question: 'What is the airspeed velocity of an unladen swallow?',
      gateways: mockRegistry,
    });
    assert.equal(noAnswer.answered, false, JSON.stringify(noAnswer).slice(0, 250));
    assert.equal(noAnswer.messageKey, 'Ai.BotNoAnswer');
    assert.equal(noAnswer.offersAPerson, true);
    assert.match(noAnswer.reply.text, /I do not have an answer/);
    assert.equal(noAnswer.recordedAsUnanswered, true);
    // and with the option off it does not even try
    await saveSettingAsync('aisettings.languagemodelanswers', false, 0);
    const offRun = await startConversationAsync({ channel: 'web', storeId: 1 });
    const off = await askAsync({
      conversationId: offRun.conversation.id,
      question: 'Where can I return a parcel?',
      gateways: mockRegistry,
    });
    assert.equal(off.answered, false);
    assert.equal(off.messageKey, 'Ai.BotNoAnswer');
    assert.match(off.why, /language-model option is off/);
    await saveSettingAsync('aisettings.languagemodelanswers', true, 0);
  });

  test('AC-AI-003-01-04', async () => {
    // "a conversation starts on any channel, when the first message is shown, then it begins with
    //  the disclosure Ai.Disclosure"
    for (const channel of ['web', 'whatsapp']) {
      await saveSettingAsync('aisettings.chatbotchannels', ['web', 'whatsapp'], 0);
      // eslint-disable-next-line no-await-in-loop
      const started = await startConversationAsync({ channel, storeId: 1 });
      assert.equal(started.ok, true, JSON.stringify(started).slice(0, 200));
      assert.equal(started.disclosureFirst, true, `on ${channel}`);
      assert.equal(started.messageKey, 'Ai.Disclosure');
      assert.match(started.firstMessage.text, /automated assistant/);
      assert.equal(started.rule, 'BR-AI-010');
      // eslint-disable-next-line no-await-in-loop
      const messages = await transcriptAsync(started.conversation.id);
      assert.equal(messages[0].messageKey, 'Ai.Disclosure', 'it is the first message');
    }
  });

  test('AC-AI-003-02-01', async () => {
    // "a signed-in shopper asks about an order on the website, when the assistant looks it up,
    //  then it returns the status of that customer's orders only, read through the native order
    //  service; it never states order data from the language model"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const support = await api.actorAsync(SESSIONS.support);
    await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'AI-ORD-1', orderStatus: 'Shipped', paymentStatus: 'Paid', total: 100, createdOnUtc: now(), storeId: 1,
    });
    await repository('Order').insertAsync({
      customerId: support.id, orderNumber: 'AI-ORD-OTHER', orderStatus: 'Processing', paymentStatus: 'Paid', total: 50, createdOnUtc: now(), storeId: 1,
    });
    const started = await startConversationAsync({ channel: 'web', customer: buyer, storeId: 1 });
    const mine = await orderQuestionAsync({ conversationId: started.conversation.id });
    assert.equal(mine.found, true, JSON.stringify(mine).slice(0, 250));
    assert.equal(mine.readFromNativeOrderService, true);
    assert.equal(mine.statedFromTheModel, false);
    assert.equal(mine.ownOrdersOnly, true);
    assert.ok(mine.orders.some((o) => o.orderNumber === 'AI-ORD-1'));
    assert.equal(mine.orders.some((o) => o.orderNumber === 'AI-ORD-OTHER'), false,
      'another customer order is never shown');
    // and a named order of someone else gets the not-found reply
    const theirs = await orderQuestionAsync({
      conversationId: started.conversation.id, orderNumber: 'AI-ORD-OTHER',
    });
    assert.equal(theirs.found, false);
    assert.equal(theirs.messageKey, 'Ai.OrderNotFound');
  });

  test('AC-AI-003-02-02', async () => {
    // "a WhatsApp sender asks about an order, when the assistant looks it up, then it answers only
    //  if the sender's number belongs to the order's customer; otherwise it replies
    //  Ai.OrderNotFound, the same as for an unknown order"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    await repository('Customer').updateAsync({ ...buyer, phone: '+265991000310' });
    const theirs = await startConversationAsync({
      channel: 'whatsapp', externalUserId: '+265991000310', storeId: 1,
    });
    const found = await orderQuestionAsync({
      conversationId: theirs.conversation.id, orderNumber: 'AI-ORD-1',
    });
    assert.equal(found.found, true, JSON.stringify(found).slice(0, 250));
    const stranger = await startConversationAsync({
      channel: 'whatsapp', externalUserId: '+265999999999', storeId: 1,
    });
    const notTheirs = await orderQuestionAsync({
      conversationId: stranger.conversation.id, orderNumber: 'AI-ORD-1',
    });
    const unknown = await orderQuestionAsync({
      conversationId: theirs.conversation.id, orderNumber: 'NO-SUCH-ORDER',
    });
    assert.equal(notTheirs.messageKey, 'Ai.OrderNotFound');
    assert.equal(unknown.messageKey, 'Ai.OrderNotFound');
    assert.equal(notTheirs.reply.text, unknown.reply.text, 'the same reply in both cases');
    assert.equal(notTheirs.sameAnswerForNotFoundAndNotYours, true);
    assert.deepEqual(notTheirs.rules, ['BR-AI-003', 'BR-CHN-011']);
  });

  test('AC-AI-003-03-01', async () => {
    // "the shopper asks for a person, or the assistant fails to answer the configured number of
    //  times in a row, when hand-off is triggered, then the conversation and its transcript pass
    //  to the live chat console (CRM-008) and the shopper sees Ai.HandOffAgent; when no agent is
    //  available a ticket is created through IC-CRM-04 ReceiveInbound with channel Chat (web) or
    //  WhatsApp and the transcript, and the shopper sees Ai.HandOffTicket"
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    await askAsync({
      conversationId: started.conversation.id, question: 'a question nobody answered', gateways: mockRegistry,
    });
    const asked = await handOffAsync({
      conversationId: started.conversation.id, askedForAPerson: true, staffOnline: true, gateways: mockRegistry,
    });
    assert.equal(asked.ok, true, JSON.stringify(asked).slice(0, 250));
    assert.equal(asked.status, CONVERSATION_STATE.HandedOff);
    assert.equal(asked.messageKey, 'Ai.HandOffAgent');
    assert.equal(asked.transcriptPassed, true);
    assert.equal(asked.passedToConsole, true);
    assert.equal(asked.consoleOwner, 'PRD-CRM-008');
    // with nobody available a ticket is made instead
    const second = await startConversationAsync({ channel: 'whatsapp', externalUserId: '+265991000320', storeId: 1 });
    const ticketed = await handOffAsync({
      conversationId: second.conversation.id, askedForAPerson: true, staffOnline: false, gateways: mockRegistry,
    });
    assert.equal(ticketed.status, CONVERSATION_STATE.Ticketed, JSON.stringify(ticketed).slice(0, 250));
    assert.equal(ticketed.messageKey, 'Ai.HandOffTicket');
    assert.equal(ticketed.ticketCreated, true);
    assert.equal(ticketed.ticketChannel, 'WhatsApp');
    assert.equal(ticketed.ticketContract, 'IC-CRM-04');
    // or by the failure count, which is a setting
    const third = await startConversationAsync({ channel: 'web', storeId: 1 });
    const tooEarly = await handOffAsync({ conversationId: third.conversation.id, gateways: mockRegistry });
    assert.equal(tooEarly.notDue, true, 'not due before the count is reached');
    assert.equal(tooEarly.handOffThreshold, 2);
    for (const q of ['something unanswerable', 'another unanswerable thing']) {
      // eslint-disable-next-line no-await-in-loop
      await askAsync({ conversationId: third.conversation.id, question: q, gateways: mockRegistry });
    }
    const byFailures = await handOffAsync({
      conversationId: third.conversation.id, staffOnline: true, gateways: mockRegistry,
    });
    assert.equal(byFailures.ok, true, JSON.stringify(byFailures).slice(0, 250));
    assert.equal(byFailures.status, CONVERSATION_STATE.HandedOff);
  });

  test('AC-AI-003-03-02', async () => {
    // "the language-model provider returns an error or exceeds
    //  ArtificialIntelligenceSettings.RequestTimeout (native default 30 seconds when unset), when
    //  the assistant needs it, then the assistant replies Ai.BotUnavailable and offers a person;
    //  the error is logged"
    await saveSettingAsync('aisettings.languagemodelanswers', true, 0);
    setMockHealth('Ai.LanguageModel', 'failing');
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    const out = await askAsync({
      conversationId: started.conversation.id,
      question: 'Where can I return a parcel?',
      gateways: mockRegistry,
    });
    assert.equal(out.answered, false, JSON.stringify(out).slice(0, 250));
    assert.equal(out.messageKey, 'Ai.BotUnavailable');
    assert.equal(out.offersAPerson, true);
    assert.equal(out.logged, true);
    assert.match(out.reply.text, /not available at the moment/);
    const logs = await repository('Log')
      .getAllAsync((l) => l.feature === 'PRD-AI-003' && l.level === 'Error');
    assert.ok(logs.length > 0, 'the error is in the log');
    setMockHealth('Ai.LanguageModel', 'healthy');
  });

  test('AC-AI-003-04-01', async () => {
    // "a user with AI.Core.Chatbot.CreateEditDelete changes channels, sources, languages or
    //  hand-off rules, when they save, then new conversations use the new settings and the change
    //  is audited"
    const refused = await api.post('/api/ai/chatbot/settings', {
      channels: ['web'], handOffFailureCount: 5,
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Chatbot.CreateEditDelete');
    const saved = await api.post('/api/ai/chatbot/settings', {
      channels: ['web', 'whatsapp'],
      sources: ['approved answers', 'published topics'],
      languages: ['en', 'ny'],
      handOffFailureCount: 3,
      inactivityMinutes: 30,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 250));
    assert.equal(saved.usedByNewConversations, true);
    assert.equal(saved.openConversationsKeepTheirSettings, true);
    assert.deepEqual(saved.settings.languages, ['en', 'ny']);
    const trail = await auditTrailAsync({ entity: 'AiChatbotSetting' });
    assert.ok(trail.some((e) => e.event === 'AUD-AI-001'), JSON.stringify(trail).slice(0, 200));
    // a new conversation carries the new settings
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    assert.equal(started.conversation.settingsAtStart.handOffFailureCount, 3);
  });

  test('AC-AI-003-04-02', async () => {
    // "feature PRD-AI-003 is off for store S (productfeature.PRD-AI-003 read through IC-PLT-02),
    //  when a page of store S is rendered or a WhatsApp message for store S arrives, then the chat
    //  widget is not rendered and CHN-006 does not route the message to the chatbot"
    await saveSettingAsync('productfeature.prd-ai-003', false, 0);
    const widget = await widgetStateAsync({ storeId: 1 });
    assert.equal(widget.enabled, false);
    assert.equal(widget.rendered, false, 'the widget is not rendered');
    const refusedStart = await startConversationAsync({ channel: 'web', storeId: 1 });
    assert.equal(refusedStart.featureOff, true);
    assert.equal(refusedStart.widgetRendered, false);
    assert.equal(refusedStart.contract, 'IC-PLT-02');
    const inbound = await answerInboundAsync({
      channel: 'whatsapp', sender: '+265991000330', text: 'anything', gateways: mockRegistry, storeId: 1,
    });
    assert.equal(inbound.featureOff, true);
    assert.equal(inbound.routedToChatbot, false, 'CHN-006 does not route it here');
    assert.equal(inbound.replySent, false);
    assert.equal(inbound.rule, 'BR-AI-006');
    await saveSettingAsync('productfeature.prd-ai-003', true, 0);
  });

  test('AC-AI-003-05-01', async () => {
    // "questions were answered with Ai.BotNoAnswer or handed off, when a user with
    //  AI.Core.Chatbot.View opens the unanswered list, then each question is listed with its count
    //  and last date, with a link to create or update a CRM-007 response"
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    for (const n of [1, 2]) {
      // eslint-disable-next-line no-await-in-loop
      await askAsync({
        conversationId: started.conversation.id,
        question: 'Do you deliver to the moon?',
        gateways: mockRegistry,
      });
    }
    const refused = await api.get('/api/ai/chatbot/unanswered', SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Chatbot.View');
    const listed = await api.get('/api/ai/chatbot/unanswered');
    assert.equal(listed.ok, true, JSON.stringify(listed).slice(0, 250));
    const row = listed.questions.find((q) => q.question === 'Do you deliver to the moon?');
    assert.ok(row, JSON.stringify(listed.questions).slice(0, 250));
    assert.equal(row.count, 2, 'with its count');
    assert.ok(row.lastAskedOnUtc, 'and its last date');
    assert.equal(row.responseOwner, 'PRD-CRM-007');
    assert.match(row.createOrUpdateResponseAt, /ready-made-answers/);
  });
});

/* ====================================================== PRD-AI-010 ==================== */

describe('PRD-AI-010 AI governance', () => {
  test('AC-AI-010-01-01', async () => {
    // "the chatbot is enabled, when a conversation starts on any channel, then the disclosure
    //  Ai.Disclosure is the first message"
    const view = await api.get('/api/ai/governance/disclosure');
    assert.equal(view.disclosure.messageKey, 'Ai.Disclosure');
    assert.equal(view.disclosure.firstMessage, true);
    assert.equal(view.disclosure.rule, 'BR-AI-010');
    assert.equal(view.label.messageKey, 'Ai.GeneratedLabel');
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    const messages = await transcriptAsync(started.conversation.id);
    assert.equal(messages[0].text, view.disclosure.text);
  });

  test('AC-AI-010-01-02', async () => {
    // "content was generated or translated by AI and accepted by a person, when it is saved, then
    //  an AiUseLog entry records feature, user, entity, provider and time"
    const { logAiUseAsync } = await import('../../packages/server/src/plugins/product-ai/services/governance.js');
    const logged = await logAiUseAsync({
      feature: 'PRD-AI-002',
      user: admin,
      entityName: 'Product',
      entityId: 7,
      provider: 'Ai.LanguageModel',
      model: 'the configured provider',
      storeId: 1,
    });
    assert.equal(logged.ok, true);
    for (const field of ['feature', 'userEmail', 'entityName', 'entityId', 'provider', 'createdOnUtc']) {
      assert.ok(logged.entry[field] !== undefined && logged.entry[field] !== null, `the entry records ${field}`);
    }
    assert.equal(logged.auditEvent, 'AUD-AI-003');
    const refused = await api.get('/api/ai/governance/use-log', SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Governance.View');
    const rows = await api.get('/api/ai/governance/use-log?feature=PRD-AI-002');
    assert.ok(rows.some((r) => r.id === logged.entry.id), JSON.stringify(rows).slice(0, 200));
  });

  test('AC-AI-010-02-01', async () => {
    // "the chatbot answered from approved content, when the shopper asks why or where the answer
    //  came from, then the assistant lists the titles of the source responses or topics used"
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    const answered = await askAsync({
      conversationId: started.conversation.id,
      question: 'How long does delivery take in Blantyre?',
      gateways: mockRegistry,
    });
    assert.equal(answered.answered, true, JSON.stringify(answered).slice(0, 200));
    const sources = await answerSourcesAsync({ conversationId: started.conversation.id });
    assert.equal(sources.ok, true, JSON.stringify(sources).slice(0, 200));
    assert.equal(sources.messageKey, 'Ai.AnswerSources');
    assert.ok(sources.sources.length > 0, 'the titles it used');
    assert.match(sources.text, /This answer is based on/);
    assert.match(sources.text, /How long does delivery take/);
  });

  test('AC-AI-010-02-02', async () => {
    // "a model score affected a transaction (AI-006), when fraud staff open the flag, then the
    //  score, the model version and the main reasons are shown"
    const { scoreAsync } = await import('../../packages/server/src/plugins/product-ai/services/models.js');
    const transaction = await repository('PaymentTransaction').insertAsync({
      customerId: (await api.actorAsync(SESSIONS.buyer)).id,
      status: 'Pending',
      amount: 450,
      currency: 'MWK',
      createdOnUtc: now(),
      storeId: 1,
    });
    const scored = await scoreAsync({
      transactionId: transaction.id, amount: 450, gateways: mockRegistry, storeId: 1,
    });
    assert.equal(typeof scored.score, 'number', JSON.stringify(scored).slice(0, 250));
    assert.ok(scored.modelVersion, 'the model version');
    assert.ok(scored.reasons.length > 0, 'and the main reasons');
    const results = await api.get('/api/ai/models/results?model=fraud');
    const row = results.find((r) => Number(r.entityId) === Number(transaction.id));
    assert.ok(row, JSON.stringify(results).slice(0, 250));
    assert.equal(row.modelVersion, scored.modelVersion);
    assert.deepEqual(row.reasons, scored.reasons);
    assert.equal(scored.rule, 'BR-AI-011');
  });

  test('AC-AI-010-03-01', async () => {
    // "a shopper is chatting with the assistant, when they ask for a person at any time, then
    //  hand-off follows AC-AI-003-03-01"
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    // straight away, with no failures at all
    const handed = await handOffAsync({
      conversationId: started.conversation.id, askedForAPerson: true, staffOnline: true, gateways: mockRegistry,
    });
    assert.equal(handed.ok, true, JSON.stringify(handed).slice(0, 250));
    assert.equal(handed.status, CONVERSATION_STATE.HandedOff);
    assert.equal(handed.messageKey, 'Ai.HandOffAgent');
    assert.equal(handed.transcriptPassed, true);
    // and the conversation is closed by CRM afterwards (SM-AI-01)
    const closed = await closeConversationAsync({ conversationId: started.conversation.id });
    assert.equal(closed.status, CONVERSATION_STATE.Closed);
  });

  test('AC-AI-010-04-01', async () => {
    // "an AI feature is enabled for a client, when an administrator opens the AI use register,
    //  then the feature is listed with provider, data categories sent, disclosure text, owner and
    //  review date; a feature without a register entry is shown as incomplete"
    const refused = await api.get('/api/ai/governance/register', SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Governance.View');
    const before = await api.get('/api/ai/governance/register');
    assert.equal(before.ok, true, JSON.stringify(before).slice(0, 200));
    assert.ok(before.incomplete.includes('PRD-AI-003'), 'a feature with no entry is incomplete');
    const refusedSave = await api.post('/api/ai/governance/register', {
      feature: 'PRD-AI-003', provider: 'nope',
    }, SESSIONS.buyer);
    assert.equal(refusedSave.denied, true);
    assert.equal(refusedSave.permission, 'AI.Core.Governance.CreateEditDelete');
    const saved = await api.post('/api/ai/governance/register', {
      feature: 'PRD-AI-003',
      provider: 'Ai.LanguageModel',
      dataCategoriesSent: ['the question the shopper typed'],
      disclosureText: 'You are chatting with an automated assistant.',
      owner: 'the customer service manager',
      reviewDate: '2027-06-30',
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    assert.equal(saved.auditEvent, 'AUD-AI-004');
    const after = await api.get('/api/ai/governance/register');
    const row = after.entries.find((e) => e.feature === 'PRD-AI-003');
    assert.equal(row.incomplete, false, JSON.stringify(row).slice(0, 250));
    assert.equal(row.provider, 'Ai.LanguageModel');
    assert.deepEqual(row.dataCategoriesSent, ['the question the shopper typed']);
    assert.equal(row.owner, 'the customer service manager');
    assert.equal(row.reviewDate, '2027-06-30');
    assert.equal(after.incomplete.includes('PRD-AI-003'), false);
    const trail = await auditTrailAsync({ entity: 'AiUseRegister', entityId: saved.entry.id });
    assert.ok(trail.some((e) => e.event === 'AUD-AI-004'));
  });

  test('AC-AI-010-04-02', async () => {
    // "a model that scores or ranks people is enabled (AI-006, AI-007), when its monitoring period
    //  ends, then the external platform's bias report for that model is linked in the register; a
    //  model without a report for the period is shown as overdue"
    assert.deepEqual(SCORING_FEATURES, ['PRD-AI-006', 'PRD-AI-007']);
    const period = new Date().toISOString().slice(0, 7);
    const before = await api.get('/api/ai/governance/register');
    assert.ok(before.overdue.includes('PRD-AI-006'), JSON.stringify(before.overdue));
    assert.ok(before.overdue.includes('PRD-AI-007'));
    const refusedForOther = await api.post('/api/ai/governance/bias-report', {
      feature: 'PRD-AI-003', period, link: 'https://example.invalid/report',
    });
    assert.equal(refusedForOther.refused, true, 'a bias report is only for a scoring model');
    assert.equal(refusedForOther.rule, 'BR-AI-011');
    const linked = await api.post('/api/ai/governance/bias-report', {
      feature: 'PRD-AI-006', period, link: 'https://example.invalid/bias/ai-006',
    });
    assert.equal(linked.ok, true, JSON.stringify(linked).slice(0, 200));
    assert.equal(linked.producedBy, 'the external platform');
    const after = await api.get('/api/ai/governance/register');
    const row = after.entries.find((e) => e.feature === 'PRD-AI-006');
    assert.equal(row.biasReportLink, 'https://example.invalid/bias/ai-006');
    assert.equal(row.biasReportPeriod, period);
    assert.equal(row.biasReportOverdue, false);
    assert.ok(after.overdue.includes('PRD-AI-007'), 'the one with no report is still overdue');
  });

  test('AC-AI-PERM-BR-AI-005', async () => {
    // BR-AI-005: what a feature may send is what its register entry lists, and the country profile
    // of SEC-012 decides whether personal data may leave at all; AI decides nothing itself
    const allowed = await sendingAllowedAsync({
      feature: 'PRD-AI-003', dataCategory: 'the question the shopper typed', countryCode: 'MW', storeId: 1,
    });
    assert.equal(allowed.allowed, true, JSON.stringify(allowed).slice(0, 250));
    assert.equal(allowed.countryProfileOwner, 'PRD-SEC-012');
    assert.equal(allowed.rule, 'BR-AI-005');
    const notListed = await sendingAllowedAsync({
      feature: 'PRD-AI-003', dataCategory: 'the shopper name and address', countryCode: 'MW', storeId: 1,
    });
    assert.equal(notListed.allowed, false);
    assert.match(notListed.why, /does not list/);
    const noEntry = await sendingAllowedAsync({
      feature: 'PRD-AI-008', dataCategory: 'order history', storeId: 1,
    });
    assert.equal(noEntry.allowed, false);
    assert.equal(noEntry.registerEntryMissing, true);
  });

  test('AC-AI-SM-01-inactivity', async () => {
    // SM-AI-01: no message for the inactivity period closes the conversation; the period is a
    // setting the source does not state, so nothing closes until a client sets one
    await deleteSettingAsync('aisettings.inactivityminutes', 1);
    await deleteSettingAsync('aisettings.inactivityminutes', 0);
    const notConfigured = await closeIdleConversationsAsync({ storeId: 1 });
    assert.equal(notConfigured.notConfigured, true);
    assert.equal(notConfigured.setting, 'aisettings.inactivityminutes');
    assert.deepEqual(notConfigured.closed, []);
    const started = await startConversationAsync({ channel: 'web', storeId: 1 });
    await repository('ChatConversation').updateAsync({
      ...await repository('ChatConversation').getByIdAsync(started.conversation.id),
      lastMessageOnUtc: new Date(Date.now() - 120 * 60000).toISOString(),
    });
    await saveSettingAsync('aisettings.inactivityminutes', 30, 0);
    const closed = await closeIdleConversationsAsync({ storeId: 1 });
    assert.ok(closed.closed.some((c) => Number(c.id) === Number(started.conversation.id)),
      JSON.stringify(closed).slice(0, 250));
    assert.equal(closed.stateModel, 'SM-AI-01');
    const row = await repository('ChatConversation').getByIdAsync(started.conversation.id);
    assert.equal(row.status, CONVERSATION_STATE.Closed);
    assert.equal(row.closedBecause, 'inactivity');
  });
});
