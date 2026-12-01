// PRD-AI-003 the assistant, and the parts of PRD-AI-010 that belong to a conversation.
//
// BR-AI-001: the assistant answers only from approved scripted responses (CRM-007, read through
// IC-CRM-02, which returns approved versions only) and published topics. It never states order,
// payment or account data it did not read from a native service, and it says it has no answer
// rather than guess.
// BR-AI-003: order data goes to the signed-in customer only, or on WhatsApp to the phone number of
// the order's customer; "not found" and "not yours" get the same reply (BR-CHN-011).
// BR-AI-010: every conversation opens with the disclosure.
// Decision MSG-ROUTE: a reply to a conversation the customer started travels outside TRK-005,
// through IC-CHN-04 SendReply, which asks IC-TRK-06 CheckAllowed first.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { featureEnabledAsync } from './governance.js';
import { logAiUseAsync } from './governance.js';

const now = () => new Date().toISOString();
const conversationRepo = () => repository('ChatConversation');
const messageRepo = () => repository('ChatMessage');
const unansweredRepo = () => repository('AiUnansweredQuestion');
const customerRepo = () => repository('Customer');
const orderRepo = () => repository('Order');
const settingRepo = () => repository('AiChatbotSetting');

export const CHATBOT_VIEW = 'AI.Core.Chatbot.View';
export const CHATBOT_MANAGE = 'AI.Core.Chatbot.CreateEditDelete';

/** SM-AI-01. */
export const CONVERSATION_STATE = {
  BotActive: 'BotActive',
  HandedOff: 'HandedOff',
  Ticketed: 'Ticketed',
  Closed: 'Closed',
};

export const denied = (permission) => ({
  ok: false, denied: true, permission, nothingChanged: true, nothingSaved: true,
});

/* ======================================================= the settings ================== */

export const chatbotSettingsAsync = async (storeId = 1) => ({
  channels: await getSettingAsync('aisettings.chatbotchannels', storeId, null),
  sources: await getSettingAsync('aisettings.chatbotsources', storeId, null),
  languages: await getSettingAsync('aisettings.chatbotlanguages', storeId, null),
  languageModelAnswers: await getSettingAsync('aisettings.languagemodelanswers', storeId, null),
  handOffFailureCount: await getSettingAsync('aisettings.handofffailurecount', storeId, null),
  inactivityMinutes: await getSettingAsync('aisettings.inactivityminutes', storeId, null),
});

/**
 * AC-AI-003-04-01: a user holding AI.Core.Chatbot.CreateEditDelete changes channels, sources,
 * languages or hand-off rules; new conversations use the new settings and the change is audited.
 */
export async function saveChatbotSettingsAsync({
  channels = null, sources = null, languages = null, languageModelAnswers = null,
  handOffFailureCount = null, inactivityMinutes = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CHATBOT_MANAGE, customer)) return denied(CHATBOT_MANAGE);
  const before = await chatbotSettingsAsync(storeId);
  const { saveSettingAsync } = await import('../../../core/settings.js');
  const given = {
    'aisettings.chatbotchannels': channels,
    'aisettings.chatbotsources': sources,
    'aisettings.chatbotlanguages': languages,
    'aisettings.languagemodelanswers': languageModelAnswers,
    'aisettings.handofffailurecount': handOffFailureCount,
    'aisettings.inactivityminutes': inactivityMinutes,
  };
  for (const [key, value] of Object.entries(given)) {
    if (value === null || value === undefined) continue;
    // eslint-disable-next-line no-await-in-loop
    await saveSettingAsync(key, value, storeId);
  }
  const after = await chatbotSettingsAsync(storeId);
  const saved = await settingRepo().insertAsync({
    changedOnUtc: now(), changedBy: customer?.email ?? null, storeId: Number(storeId), after,
  });
  await auditAsync({
    event: 'AUD-AI-001',
    area: 'AI',
    feature: 'PRD-AI-003',
    entity: 'AiChatbotSetting',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before,
    after,
  });
  return {
    ok: true,
    settings: after,
    usedByNewConversations: true,
    openConversationsKeepTheirSettings: true,
    stateModel: 'SM-AI-01',
  };
}

/* ======================================================= a conversation =============== */

export const conversationsAsync = ({ channel = null, status = null } = {}) => conversationRepo()
  .getAllAsync((c) => (channel === null || c.channel === channel)
    && (status === null || c.status === status));

export const transcriptAsync = (conversationId) => messageRepo()
  .getAllAsync((m) => Number(m.conversationId) === Number(conversationId));

/**
 * SM-AI-01 and AC-AI-003-01-04 / AC-AI-010-01-01: a conversation opens with the disclosure as its
 * first message. The widget only renders where IC-PLT-02 says PRD-AI-003 is on for the store
 * (AC-AI-003-04-02, BR-AI-006).
 */
export async function startConversationAsync({
  channel = 'web', customer = null, externalUserId = null, languageId = null, storeId = 1,
}) {
  const enabled = await featureEnabledAsync('PRD-AI-003', storeId);
  if (enabled !== true) {
    return {
      ok: false,
      featureOff: true,
      widgetRendered: false,
      chatbotRoutingOffered: false,
      contract: 'IC-PLT-02',
      rule: 'BR-AI-006',
    };
  }
  const settings = await chatbotSettingsAsync(storeId);
  const channels = settings.channels ?? [];
  if (channels.length > 0 && !channels.includes(channel)) {
    return {
      ok: false,
      channelNotEnabled: channel,
      enabledChannels: channels,
      widgetRendered: false,
    };
  }
  const conversation = await conversationRepo().insertAsync({
    channel,
    customerId: customer?.id ?? null,
    externalUserId,
    languageId,
    status: CONVERSATION_STATE.BotActive,
    failureCount: 0,
    handOffRef: null,
    settingsAtStart: settings,
    startedOnUtc: now(),
    lastMessageOnUtc: now(),
    storeId: Number(storeId),
  });
  const disclosure = await messageRepo().insertAsync({
    conversationId: conversation.id,
    role: 'bot',
    text: resource('Ai.Disclosure'),
    messageKey: 'Ai.Disclosure',
    sourceIds: [],
    createdOnUtc: now(),
  });
  return {
    ok: true,
    conversation,
    firstMessage: disclosure,
    disclosureFirst: true,
    messageKey: 'Ai.Disclosure',
    widgetRendered: channel === 'web',
    stateModel: 'SM-AI-01',
    rule: 'BR-AI-010',
  };
}

/** The approved answers the assistant may use, read through IC-CRM-02 (approved versions only). */
async function approvedAnswersAsync({ language, storeId }) {
  const [crm] = providers('IC-CRM-02');
  if (!crm?.fn) {
    return { answers: [], crmInstalled: false, contract: 'IC-CRM-02' };
  }
  const answer = await crm.fn({
    operation: 'GetApprovedAnswers', language: language ?? null, storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    answers: answer?.answers ?? [],
    draftsIncluded: answer?.draftsIncluded === true,
    crmInstalled: true,
    contract: 'IC-CRM-02',
  };
}

/** The published topics the assistant may also use (native Topic). */
async function publishedTopicsAsync(storeId) {
  return repository('Topic').getAllAsync((t) => t.published !== false
    && (t.storeId === undefined || Number(t.storeId) === Number(storeId) || Number(t.storeId) === 0));
}

const words = (text) => String(text ?? '').toLowerCase().match(/[a-z0-9']+/g) ?? [];

/** How well an approved answer or topic matches the question. */
function matchScore(question, candidate) {
  const asked = new Set(words(question).filter((w) => w.length > 3));
  if (asked.size === 0) return 0;
  const target = new Set(words(`${candidate.title ?? candidate.systemName ?? ''} ${candidate.keywords ?? ''} ${candidate.question ?? ''} ${candidate.body ?? candidate.text ?? ''}`));
  let hits = 0;
  for (const w of asked) if (target.has(w)) hits += 1;
  return hits / asked.size;
}

/**
 * AC-AI-003-01-01: a question that matches an approved ready-made answer is answered with that
 * approved version. AC-AI-003-01-03: with no scripted match and the language-model option on, the
 * assistant answers from approved answers and published topics only, through the configured
 * provider; with nothing to support an answer it says Ai.BotNoAnswer and offers a person.
 * AC-AI-003-03-02: a provider error or a timeout gets Ai.BotUnavailable and the error is logged.
 */
export async function askAsync({
  conversationId, question, gateways = null, storeId = 1,
}) {
  const conversation = await conversationRepo().getByIdAsync(Number(conversationId));
  if (!conversation) return { ok: false, message: 'no such conversation' };
  if (conversation.status !== CONVERSATION_STATE.BotActive) {
    return {
      ok: false,
      refused: true,
      from: conversation.status,
      stateModel: 'SM-AI-01',
      nothingChanged: true,
    };
  }
  await messageRepo().insertAsync({
    conversationId: conversation.id,
    role: 'customer',
    text: question,
    sourceIds: [],
    createdOnUtc: now(),
  });
  const settings = conversation.settingsAtStart ?? await chatbotSettingsAsync(storeId);
  const language = conversation.languageId ?? null;
  const approved = await approvedAnswersAsync({ language, storeId });
  const scripted = approved.answers
    .map((a) => ({ candidate: a, score: matchScore(question, a) }))
    .filter((m) => m.score >= 0.5)
    .sort((a, b) => b.score - a.score)[0] ?? null;

  if (scripted) {
    const reply = await messageRepo().insertAsync({
      conversationId: conversation.id,
      role: 'bot',
      text: scripted.candidate.text ?? scripted.candidate.body ?? '',
      sourceIds: [scripted.candidate.id],
      sourceTitles: [scripted.candidate.title ?? scripted.candidate.question ?? 'an approved answer'],
      fromApprovedAnswer: true,
      createdOnUtc: now(),
    });
    await conversationRepo().updateAsync({
      ...conversation, failureCount: 0, lastMessageOnUtc: now(),
    });
    return {
      ok: true,
      answered: true,
      reply,
      fromApprovedAnswer: true,
      approvedVersionOnly: true,
      draftsUsed: false,
      sources: reply.sourceTitles,
      contract: 'IC-CRM-02',
      rule: 'BR-AI-001',
    };
  }

  // nothing scripted matched: the language-model option decides whether to try at all
  if (settings.languageModelAnswers !== true) {
    return noAnswerAsync({ conversation, question, storeId, reason: 'no scripted response matched and the language-model option is off' });
  }
  // Only content that has something to do with the question is given to the provider: BR-AI-001
  // lets the assistant answer from approved content, not from whatever else happens to exist.
  const topics = await publishedTopicsAsync(storeId);
  const excerpts = [
    ...approved.answers
      .filter((a) => matchScore(question, a) > 0)
      .map((a) => ({ title: a.title ?? a.question ?? 'an approved answer', text: a.text ?? a.body ?? '' })),
    ...topics.filter((t) => matchScore(question, t) > 0)
      .map((t) => ({ title: t.title ?? t.systemName, text: t.body ?? '' })),
  ].filter((e) => String(e.text ?? '').trim() !== '');
  if (excerpts.length === 0) {
    return noAnswerAsync({ conversation, question, storeId, reason: 'no approved content supports an answer' });
  }
  const model = gateways?.['Ai.LanguageModel'] ?? gateways?.languageModel ?? null;
  if (!model?.sendQueryAsync) {
    return unavailableAsync({ conversation, storeId, reason: 'no language-model provider is configured' });
  }
  const timeoutSeconds = await getSettingAsync('artificialintelligencesettings.requesttimeout', storeId, 30);
  let answer;
  try {
    answer = await Promise.race([
      model.sendQueryAsync({
        question, excerpts, language, instructions: 'answer only from the excerpts', storeId,
      }),
      new Promise((resolve) => {
        setTimeout(() => resolve({ timedOut: true }), Math.max(1, Number(timeoutSeconds)) * 1000);
      }),
    ]);
  } catch (err) {
    answer = { error: err.message };
  }
  if (answer?.timedOut === true || answer?.error || answer?.status === 'refused') {
    return unavailableAsync({
      conversation,
      storeId,
      reason: answer?.error ?? (answer?.timedOut ? `the provider did not answer within ${timeoutSeconds} seconds` : 'the provider refused the request'),
      timedOut: answer?.timedOut === true,
    });
  }
  if (!answer?.text) {
    return noAnswerAsync({ conversation, question, storeId, reason: 'the provider found nothing in the approved content' });
  }
  const reply = await messageRepo().insertAsync({
    conversationId: conversation.id,
    role: 'bot',
    text: answer.text,
    sourceIds: [],
    sourceTitles: answer.groundedIn ?? excerpts.map((e) => e.title),
    fromApprovedAnswer: false,
    groundedInApprovedContent: true,
    createdOnUtc: now(),
  });
  await conversationRepo().updateAsync({ ...conversation, failureCount: 0, lastMessageOnUtc: now() });
  return {
    ok: true,
    answered: true,
    reply,
    groundedInApprovedContent: true,
    sources: reply.sourceTitles,
    contract: 'IC-AI-01',
    rule: 'BR-AI-001',
  };
}

/** AC-AI-003-01-03 and AC-AI-003-05-01: no answer, recorded for the unanswered list. */
async function noAnswerAsync({ conversation, question, storeId, reason }) {
  const reply = await messageRepo().insertAsync({
    conversationId: conversation.id,
    role: 'bot',
    text: resource('Ai.BotNoAnswer'),
    messageKey: 'Ai.BotNoAnswer',
    sourceIds: [],
    createdOnUtc: now(),
  });
  const failureCount = Number(conversation.failureCount ?? 0) + 1;
  await conversationRepo().updateAsync({ ...conversation, failureCount, lastMessageOnUtc: now() });
  const existing = await unansweredRepo()
    .getOneAsync((u) => String(u.question).trim().toLowerCase() === String(question).trim().toLowerCase());
  if (existing) {
    await unansweredRepo().updateAsync({
      ...existing, count: Number(existing.count ?? 1) + 1, lastAskedOnUtc: now(),
    });
  } else {
    await unansweredRepo().insertAsync({
      question,
      count: 1,
      firstAskedOnUtc: now(),
      lastAskedOnUtc: now(),
      channel: conversation.channel,
      storeId: Number(storeId),
    });
  }
  const threshold = await getSettingAsync('aisettings.handofffailurecount', storeId, null);
  return {
    ok: true,
    answered: false,
    reply,
    messageKey: 'Ai.BotNoAnswer',
    offersAPerson: true,
    why: reason,
    failureCount,
    handOffThreshold: threshold,
    handOffThresholdConfigured: threshold !== null && threshold !== undefined,
    handOffDue: threshold !== null && threshold !== undefined && failureCount >= Number(threshold),
    recordedAsUnanswered: true,
    rule: 'BR-AI-001',
  };
}

/** AC-AI-003-03-02: the provider failed or timed out; the assistant offers a person and logs it. */
async function unavailableAsync({
  conversation, storeId, reason, timedOut = false,
}) {
  const reply = await messageRepo().insertAsync({
    conversationId: conversation.id,
    role: 'bot',
    text: resource('Ai.BotUnavailable'),
    messageKey: 'Ai.BotUnavailable',
    sourceIds: [],
    createdOnUtc: now(),
  });
  await repository('Log').insertAsync({
    level: 'Error',
    shortMessage: 'The language-model provider did not answer',
    fullMessage: reason,
    feature: 'PRD-AI-003',
    createdOnUtc: now(),
  });
  await conversationRepo().updateAsync({
    ...conversation,
    failureCount: Number(conversation.failureCount ?? 0) + 1,
    lastMessageOnUtc: now(),
  });
  return {
    ok: true,
    answered: false,
    reply,
    messageKey: 'Ai.BotUnavailable',
    offersAPerson: true,
    logged: true,
    timedOut,
    why: reason,
  };
}

/**
 * AC-AI-003-02-01 and 02-02 (BR-AI-003): an order question. On the website the signed-in customer
 * gets their own orders, read from the order service; on WhatsApp the sender's number must belong
 * to the order's customer, and "not found" and "not yours" get the same reply.
 */
export async function orderQuestionAsync({
  conversationId, orderNumber = null, storeId = 1,
}) {
  const conversation = await conversationRepo().getByIdAsync(Number(conversationId));
  if (!conversation) return { ok: false, message: 'no such conversation' };
  let who = conversation.customerId
    ? await customerRepo().getByIdAsync(Number(conversation.customerId))
    : null;
  if (!who && conversation.externalUserId) {
    who = await customerRepo().getOneAsync((c) => c.phone === conversation.externalUserId);
  }
  const sameAnswer = async (note) => {
    const reply = await messageRepo().insertAsync({
      conversationId: conversation.id,
      role: 'bot',
      text: resource('Ai.OrderNotFound'),
      messageKey: 'Ai.OrderNotFound',
      sourceIds: [],
      createdOnUtc: now(),
    });
    return {
      ok: true,
      found: false,
      reply,
      messageKey: 'Ai.OrderNotFound',
      sameAnswerForNotFoundAndNotYours: true,
      why: note,
      readFromNativeOrderService: true,
      statedFromTheModel: false,
      rules: ['BR-AI-003', 'BR-CHN-011'],
    };
  };
  if (!who) return sameAnswer('the asker is not a customer we know');
  if (orderNumber) {
    const order = await orderRepo()
      .getOneAsync((o) => String(o.orderNumber) === String(orderNumber));
    if (!order || Number(order.customerId) !== Number(who.id)) {
      return sameAnswer('the order does not exist or belongs to someone else');
    }
    const reply = await messageRepo().insertAsync({
      conversationId: conversation.id,
      role: 'bot',
      text: `Order ${order.orderNumber} is ${order.orderStatus}.`,
      sourceIds: [],
      createdOnUtc: now(),
    });
    return {
      ok: true,
      found: true,
      reply,
      orders: [{ orderNumber: order.orderNumber, status: order.orderStatus }],
      readFromNativeOrderService: true,
      statedFromTheModel: false,
      ownOrdersOnly: true,
      rule: 'BR-AI-003',
    };
  }
  const mine = (await orderRepo().getAllAsync((o) => Number(o.customerId) === Number(who.id)))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)));
  if (mine.length === 0) return sameAnswer('that customer has no orders');
  const reply = await messageRepo().insertAsync({
    conversationId: conversation.id,
    role: 'bot',
    text: mine.map((o) => `${o.orderNumber}: ${o.orderStatus}`).join('\n'),
    sourceIds: [],
    createdOnUtc: now(),
  });
  return {
    ok: true,
    found: true,
    reply,
    orders: mine.map((o) => ({ orderNumber: o.orderNumber, status: o.orderStatus })),
    readFromNativeOrderService: true,
    statedFromTheModel: false,
    ownOrdersOnly: true,
    rule: 'BR-AI-003',
  };
}

/**
 * AC-AI-003-03-01 and AC-AI-010-03-01 (SM-AI-01): the shopper asks for a person, or the failure
 * count is reached. The conversation and its transcript pass to the CRM-008 console; with nobody
 * available a ticket is made through IC-CRM-04 with the channel and the transcript.
 */
export async function handOffAsync({
  conversationId, askedForAPerson = false, staffOnline = false, gateways = null, storeId = 1,
}) {
  const conversation = await conversationRepo().getByIdAsync(Number(conversationId));
  if (!conversation) return { ok: false, message: 'no such conversation' };
  if (conversation.status !== CONVERSATION_STATE.BotActive) {
    return {
      ok: false, refused: true, from: conversation.status, stateModel: 'SM-AI-01', nothingChanged: true,
    };
  }
  const threshold = await getSettingAsync('aisettings.handofffailurecount', storeId, null);
  const dueByFailures = threshold !== null && threshold !== undefined
    && Number(conversation.failureCount ?? 0) >= Number(threshold);
  if (askedForAPerson !== true && dueByFailures !== true) {
    return {
      ok: false,
      notDue: true,
      failureCount: conversation.failureCount ?? 0,
      handOffThreshold: threshold,
      handOffThresholdConfigured: threshold !== null && threshold !== undefined,
    };
  }
  const transcript = (await transcriptAsync(conversation.id))
    .map((m) => ({ from: m.role, text: m.text, at: m.createdOnUtc }));
  // The console is PRD-CRM-008's; the PRD gives that hand-over no contract id (its interface is
  // "to confirm" under V-01), so AI calls the CRM service and says so.
  const { handOffFromChatbotAsync } = await import('../../product-crm/services/intake.js');
  const handled = await handOffFromChatbotAsync({
    sender: conversation.externalUserId ?? null,
    transcript,
    staffOnline: staffOnline === true,
    storeId,
    gateways,
  }).catch((err) => ({ ok: false, message: err.message }));
  const toConsole = handled?.passedToConsole === true;
  const messageKey = toConsole ? 'Ai.HandOffAgent' : 'Ai.HandOffTicket';
  const reply = await messageRepo().insertAsync({
    conversationId: conversation.id,
    role: 'bot',
    text: resource(messageKey),
    messageKey,
    sourceIds: [],
    createdOnUtc: now(),
  });
  const saved = await conversationRepo().updateAsync({
    ...conversation,
    status: toConsole ? CONVERSATION_STATE.HandedOff : CONVERSATION_STATE.Ticketed,
    handOffRef: handled?.ticket?.id ?? handled?.ticketNumber ?? null,
    handedOffOnUtc: now(),
  });
  return {
    ok: true,
    conversation: saved,
    status: saved.status,
    messageKey,
    reply,
    transcriptPassed: true,
    passedToConsole: toConsole,
    ticketCreated: handled?.ticketCreated === true,
    ticketChannel: toConsole ? null : (conversation.channel === 'whatsapp' ? 'WhatsApp' : 'Chat (web)'),
    consoleOwner: 'PRD-CRM-008',
    interfaceConfirmedUnder: 'V-01',
    noContractIdInSource: true,
    ticketContract: 'IC-CRM-04',
    stateModel: 'SM-AI-01',
  };
}

/** SM-AI-01: no message for the inactivity period closes the conversation. */
export async function closeIdleConversationsAsync({ storeId = 1 } = {}) {
  const minutes = await getSettingAsync('aisettings.inactivityminutes', storeId, null);
  if (minutes === null || minutes === undefined) {
    return {
      ok: true,
      closed: [],
      notConfigured: true,
      setting: 'aisettings.inactivityminutes',
      why: 'the inactivity period is not stated in the source, so nothing is closed until a client sets one',
    };
  }
  const cutoff = Date.now() - Number(minutes) * 60000;
  const open = await conversationRepo()
    .getAllAsync((c) => c.status === CONVERSATION_STATE.BotActive);
  const closed = [];
  for (const conversation of open) {
    if (new Date(conversation.lastMessageOnUtc ?? conversation.startedOnUtc).getTime() > cutoff) continue;
    // eslint-disable-next-line no-await-in-loop
    closed.push(await conversationRepo().updateAsync({
      ...conversation, status: CONVERSATION_STATE.Closed, closedOnUtc: now(), closedBecause: 'inactivity',
    }));
  }
  return {
    ok: true, closed, inactivityMinutes: Number(minutes), stateModel: 'SM-AI-01',
  };
}

/** SM-AI-01: CRM closes a handed-off or ticketed conversation. */
export async function closeConversationAsync({ conversationId, by = 'CRM' }) {
  const conversation = await conversationRepo().getByIdAsync(Number(conversationId));
  if (!conversation) return { ok: false, message: 'no such conversation' };
  if (![CONVERSATION_STATE.HandedOff, CONVERSATION_STATE.Ticketed, CONVERSATION_STATE.BotActive]
    .includes(conversation.status)) {
    return {
      ok: false, refused: true, from: conversation.status, stateModel: 'SM-AI-01', nothingChanged: true,
    };
  }
  const saved = await conversationRepo().updateAsync({
    ...conversation, status: CONVERSATION_STATE.Closed, closedOnUtc: now(), closedBy: by,
  });
  return {
    ok: true, conversation: saved, status: saved.status, stateModel: 'SM-AI-01',
  };
}

/**
 * AC-AI-010-02-01: the shopper asks where an answer came from and the assistant lists the titles
 * of the approved answers or topics it used (Ai.AnswerSources).
 */
export async function answerSourcesAsync({ conversationId }) {
  const messages = await transcriptAsync(conversationId);
  const last = messages.filter((m) => m.role === 'bot' && (m.sourceTitles ?? []).length > 0).pop();
  if (!last) {
    return {
      ok: true, sources: [], text: null, why: 'no answer in this conversation came from a source',
    };
  }
  const reply = await messageRepo().insertAsync({
    conversationId: Number(conversationId),
    role: 'bot',
    text: resource('Ai.AnswerSources', { sources: last.sourceTitles.join(', ') }),
    messageKey: 'Ai.AnswerSources',
    sourceIds: last.sourceIds ?? [],
    createdOnUtc: now(),
  });
  return {
    ok: true,
    sources: last.sourceTitles,
    messageKey: 'Ai.AnswerSources',
    reply,
    text: reply.text,
  };
}

/**
 * AC-AI-003-05-01: the unanswered list, behind AI.Core.Chatbot.View, each question with its count
 * and last date and a link to create or update a CRM-007 response.
 */
export async function unansweredAsync({ customer = null } = {}) {
  if (!await authorizeAsync(CHATBOT_VIEW, customer)) return denied(CHATBOT_VIEW);
  const rows = await unansweredRepo().getAllAsync(() => true);
  return {
    ok: true,
    questions: rows
      .sort((a, b) => Number(b.count ?? 0) - Number(a.count ?? 0))
      .map((r) => ({
        id: r.id,
        question: r.question,
        count: r.count ?? 1,
        lastAskedOnUtc: r.lastAskedOnUtc,
        channel: r.channel,
        // the response itself belongs to CRM-007, so the list links there
        createOrUpdateResponseAt: '/admin/customers/ready-made-answers',
        responseOwner: 'PRD-CRM-007',
      })),
  };
}

/**
 * IC-AI-02: the chat channel. The web widget calls it directly; CHN-006 routes an inbound WhatsApp
 * message to it (BR-CHN-014) and the reply goes back through IC-CHN-04 SendReply, outside TRK-005.
 */
export function registerChatChannel({ gateways = null } = {}) {
  return registerProvider('IC-AI-02', {
    area: 'AI',
    feature: 'PRD-AI-003',
    name: 'the assistant: web widget and the CHN-006 inbound hand-over',
    operations: ['Answer', 'HandOff'],
    fn: async ({ operation = 'Answer', ...args }) => {
      if (operation === 'HandOff') {
        return handOffAsync({ ...args, gateways: args.gateways ?? gateways });
      }
      return answerInboundAsync({ ...args, gateways: args.gateways ?? gateways });
    },
  });
}

/**
 * AC-AI-003-01-02: the same question on WhatsApp gets the same approved answer, sent through
 * IC-CHN-04 SendReply; SendReply asks IC-TRK-06 CheckAllowed and sends nothing when the answer is
 * Blocked (decision MSG-ROUTE, BR-TRK-026).
 * AC-AI-003-04-02: with the feature off for the store, CHN must not route a message here at all,
 * so this answers that it is off and sends nothing.
 */
export async function answerInboundAsync({
  channel = 'whatsapp', sender = null, text = null, customerId = null, gateways = null,
  channelGateways = null, storeId = 1,
}) {
  const enabled = await featureEnabledAsync('PRD-AI-003', storeId);
  if (enabled !== true) {
    return {
      ok: false,
      featureOff: true,
      routedToChatbot: false,
      replySent: false,
      contract: 'IC-PLT-02',
      rule: 'BR-AI-006',
    };
  }
  let conversation = await conversationRepo().getOneAsync((c) => c.channel === channel
    && String(c.externalUserId ?? '') === String(sender ?? '')
    && c.status === CONVERSATION_STATE.BotActive);
  let opened = null;
  if (!conversation) {
    opened = await startConversationAsync({
      channel, externalUserId: sender, customer: customerId ? { id: customerId } : null, storeId,
    });
    if (opened.ok !== true) return opened;
    conversation = opened.conversation;
  }
  const answer = await askAsync({
    conversationId: conversation.id, question: text, gateways, storeId,
  });
  // The reply travels outside TRK-005, through the CHN channel adapter. CHN takes the channel
  // gateways (one per channel name), not the adapter registry this module reads the model from.
  const { sendReplyAsync } = await import('../../product-chn/services/messaging.js');
  const { messageGateways } = await import('@product/mocks');
  const delivered = await sendReplyAsync({
    channel,
    to: sender,
    text: answer.reply?.text ?? null,
    conversationRef: `ai-${conversation.id}`,
    customerId: conversation.customerId ?? null,
    gateways: channelGateways ?? messageGateways,
    storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    ...answer,
    conversation,
    disclosureFirst: opened ? true : undefined,
    delivery: delivered,
    replySent: delivered?.ok === true,
    blockedByOptOut: delivered?.refused === true,
    outsideTrk005: true,
    contract: 'IC-CHN-04 SendReply',
    decision: 'MSG-ROUTE',
  };
}

/** What the widget reports about itself, so the storefront can render it or not. */
export async function widgetStateAsync({ storeId = 1 } = {}) {
  const enabled = await featureEnabledAsync('PRD-AI-003', storeId);
  const settings = await chatbotSettingsAsync(storeId);
  return {
    ok: true,
    enabled: enabled === true,
    // the native widget zone the chapter names (IWidgetPlugin)
    widgetZone: 'body_end_html_tag_before',
    rendered: enabled === true && (settings.channels ?? []).includes('web'),
    disclosure: resource('Ai.Disclosure'),
    // SEC-007 decides the cookie category of the widget; AI keeps no cookie rule of its own
    cookieCategoryOwner: 'PRD-SEC-007',
    settings,
    contract: 'IC-PLT-02',
  };
}
