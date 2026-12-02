// Product.AI - AI capabilities
// Spec: docs/prd/modules/PRD-AI.md (wave 6 Reach)
// 10 features, 47 acceptance criteria, 0 held by an open decision.
//
// What AI owns and what it does not:
// - it owns no nopCommerce service override. It adds one action filter, on the native admin
//   meta-tag generation action, which has no permission attribute of its own (BR-AI-004), and that
//   filter is listed in the ADM extension register.
// - PRD-PLT-025 owns translation status; AI-001 writes text and calls IC-PLT-09 (BR-PLT-090).
// - PRD-CRM-007 owns the approved answers; AI-003 reads them through IC-CRM-02 and never a draft.
// - PRD-CRM-008 owns the live chat console and PRD-CRM-004 the tickets; AI-003 hands over.
// - PRD-CHN-006 brings an inbound WhatsApp message in and sends the reply back (IC-CHN-04).
// - PRD-PAY-018 owns the fraud threshold, the flag and the block; AI-006 only scores.
// - PRD-SRC-009 owns eligibility and consent; AI-007 only ranks.
// - PRD-ADM-008 owns every upload policy; a generated image goes through its check.

import { Router } from 'express';
import { answerFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { authorizeAsync } from '../../core/permissions.js';
import { registerActionFilter } from '../../core/providers.js';
import { mockRegistry } from '@product/mocks';
import { registerUploadContextAsync } from '../product-adm/services/uploads.js';
import {
  declareAiKeys, registerAiPackValidation, keyCatalogueAsync, notStatedInSource,
} from './services/keys.js';
import {
  logAiUseAsync, aiUseLogAsync, saveRegisterEntryAsync, registerAsync, registerEntriesAsync,
  linkBiasReportAsync, sendingAllowedAsync, featureEnabledAsync, generatedLabel, disclosure,
  GOVERNANCE_VIEW, GOVERNANCE_MANAGE, SCORING_FEATURES, denied,
} from './services/governance.js';
import {
  chatbotSettingsAsync, saveChatbotSettingsAsync, startConversationAsync, askAsync,
  orderQuestionAsync, handOffAsync, closeIdleConversationsAsync, closeConversationAsync,
  answerSourcesAsync, unansweredAsync, conversationsAsync, transcriptAsync, widgetStateAsync,
  registerChatChannel, answerInboundAsync, CONVERSATION_STATE, CHATBOT_VIEW, CHATBOT_MANAGE,
} from './services/chatbot.js';
import {
  preTranslateAsync, preTranslateResourcesAsync, resourceReviewAsync, acceptResourceAsync,
  saveTranslationAsync, approveDraftAsync, rejectDraftAsync, draftsAsync, translationSettingsAsync,
  approvalEntityTypesAsync, DRAFT_STATE, TRANSLATION_APPROVE, NATIVE_ENTITY_TYPES, PACK_ENTITY_TYPES,
} from './services/translation.js';
import {
  generateDescriptionAsync, generateMetaTagsAsync, suggestPriceAsync, qualityFlagsAsync,
  generateImageAsync, acceptSuggestionAsync, discardSuggestionAsync, suggestionsAsync,
  draftReplyAsync, summariseDocumentAsync, draftFromTemplateAsync, aiSettingsAsync,
  SUGGESTION_STATE, NATIVE_PERMISSION, GENERATED_IMAGE_CONTEXT, DRAFTING_USE, ASSIST_USE,
} from './services/listing.js';
import {
  readDocumentAsync, checkIdentityDocumentAsync, decideCheckAsync, documentChecksAsync,
  registerDocumentService, scoreAsync, recommendAsync, sendEventsAsync, deleteSubjectDataAsync,
  consentGivenAgainAsync, runForecastAsync, forecastsAsync, inspectPhotoAsync, decideFindingAsync,
  modelResultsAsync, registerMlService, registerRecommendationProviderAsync,
  CHECK_STATE, IDENTITY_RESULTS,
} from './services/models.js';

const AI_FEATURES = [
  'PRD-AI-001', 'PRD-AI-002', 'PRD-AI-003', 'PRD-AI-004', 'PRD-AI-005',
  'PRD-AI-006', 'PRD-AI-007', 'PRD-AI-008', 'PRD-AI-009', 'PRD-AI-010',
];

export default definePlugin({
  area: 'AI',
  startupOrder: 3500,
  async install(ctx) {
    /* ---------------------------------------- the contracts AI owns ------------------ */
    registerChatChannel({ gateways: mockRegistry });           // IC-AI-02
    registerMlService({ gateways: mockRegistry });              // IC-AI-03
    registerDocumentService({ gateways: mockRegistry });        // IC-AI-04 and IC-DOC-06
    // AC-AI-007-01-02: AI-007 registers itself as the SRC-009 recommendation provider
    await registerRecommendationProviderAsync({ gateways: mockRegistry, storeId: 1 });

    /* ---------------------------------------- the one action filter (BR-AI-004) ------ */
    // The native admin meta-tag generation action carries no permission attribute, so the AI pack
    // adds a filter that refuses a user without the entity's native create-edit-delete permission.
    // It is listed in the ADM extension register like every other extension (BR-ADM-001).
    registerActionFilter('Admin ArtificialIntelligenceController.GenerateMetaTags', {
      owner: 'Product.AI',
      feature: 'PRD-AI-002',
      order: 1000,
      note: 'refuses a user without the native create-edit-delete permission of the entity; the native action has no CheckPermission attribute',
      rule: 'BR-AI-004',
      fn: async ({ entityType, customer }) => {
        const permission = NATIVE_PERMISSION[entityType] ?? null;
        if (!permission) return { ok: false, message: `${entityType} has no meta-tag generation` };
        const allowed = await authorizeAsync(permission, customer);
        return allowed === true
          ? { ok: true }
          : {
            ok: false, denied: true, permission, sentToProvider: false, rule: 'BR-AI-004',
          };
      },
    });

    /* ---------------------------------------- the ADM-008 upload context ------------ */
    // SINGLE-FILTER: ADM-008 owns the policy; AI only names the context its generated images use
    await registerUploadContextAsync({
      code: GENERATED_IMAGE_CONTEXT,
      owningFeature: 'PRD-AI-002',
      ownEndpoint: true,
      coveredActions: ['AI generated product image accepted by a seller'],
      allowedExtensions: ['png', 'jpg', 'jpeg'],
      maxSizeKb: 8192,
      scanEnabled: true,
      failMode: 'reject',
    });

    /* ---------------------------------------- the key catalogue (BR-AI-006) --------- */
    declareAiKeys();
    registerAiPackValidation();

    /* ---------------------------------------- the routes ---------------------------- */
    const r = Router();
    const send = (fn) => async (req, res, next) => {
      try {
        // answerFor: a refusal buried inside an answer becomes the answer, never a stand-in for a list
        res.json(answerFor(await fn(req)));
      } catch (err) {
        next(err);
      }
    };
    const gated = (permission, fn) => send(async (req) => (await authorizeAsync(permission, req.actor)
      ? fn(req)
      : denied(permission)));

    /* --- PRD-AI-003 the assistant --- */
    r.get('/chatbot/widget', send((req) => widgetStateAsync({ storeId: req.storeId })));
    r.get('/chatbot/settings', gated(CHATBOT_VIEW, async (req) => ({
      ok: true, settings: await chatbotSettingsAsync(req.storeId),
    })));
    r.post('/chatbot/settings', send((req) => saveChatbotSettingsAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/chatbot/conversations', send((req) => startConversationAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/chatbot/conversations', gated(CHATBOT_VIEW, (req) => conversationsAsync({
      channel: req.query.channel ?? null, status: req.query.status ?? null,
    })));
    r.get('/chatbot/conversations/:id/transcript', gated(CHATBOT_VIEW, (req) => transcriptAsync(req.params.id)));
    r.post('/chatbot/ask', send((req) => askAsync({
      ...req.body, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.post('/chatbot/order-question', send((req) => orderQuestionAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/chatbot/hand-off', send((req) => handOffAsync({
      ...req.body, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.post('/chatbot/sources', send((req) => answerSourcesAsync({ ...req.body })));
    r.post('/chatbot/close-idle', send((req) => closeIdleConversationsAsync({ storeId: req.storeId })));
    r.post('/chatbot/close', send((req) => closeConversationAsync({ ...req.body })));
    r.get('/chatbot/unanswered', send((req) => unansweredAsync({ customer: req.actor })));
    r.post('/chatbot/inbound', send((req) => answerInboundAsync({
      ...req.body, gateways: mockRegistry, storeId: req.storeId,
    })));

    /* --- PRD-AI-001 translation --- */
    r.get('/translation/settings', send(async (req) => ({
      ok: true,
      settings: await translationSettingsAsync(req.storeId),
      approvalFor: await approvalEntityTypesAsync(req.storeId),
      entityTypes: { native: NATIVE_ENTITY_TYPES, fromPack: PACK_ENTITY_TYPES },
    })));
    r.post('/translation/pre-translate', send((req) => preTranslateAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/translation/pre-translate-resources', send((req) => preTranslateResourcesAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.get('/translation/resource-review', send((req) => resourceReviewAsync({
      languageId: req.query.languageId ?? null,
    })));
    r.post('/translation/resource-review/accept', send((req) => acceptResourceAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/translation/save', send((req) => saveTranslationAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/translation/drafts', gated(TRANSLATION_APPROVE, (req) => draftsAsync({
      status: req.query.status ?? null, entityType: req.query.entityType ?? null,
    })));
    r.post('/translation/drafts/approve', send((req) => approveDraftAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/translation/drafts/reject', send((req) => rejectDraftAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));

    /* --- PRD-AI-002 listing assistance, PRD-AI-004 and PRD-AI-009 drafting --- */
    r.get('/assist/settings', send(async (req) => ({ ok: true, settings: await aiSettingsAsync(req.storeId) })));
    r.post('/assist/description', send((req) => generateDescriptionAsync({
      ...req.body, customer: req.actor, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.post('/assist/meta-tags', send((req) => generateMetaTagsAsync({
      ...req.body, customer: req.actor, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.post('/assist/price', send((req) => suggestPriceAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/assist/quality-flags', send((req) => qualityFlagsAsync({
      productId: req.query.productId, storeId: req.storeId,
    })));
    r.post('/assist/image', send((req) => generateImageAsync({
      ...req.body, customer: req.actor, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.get('/assist/suggestions', send((req) => suggestionsAsync({
      feature: req.query.feature ?? null,
      status: req.query.status ?? null,
      entityName: req.query.entityName ?? null,
    })));
    r.post('/assist/suggestions/accept', send((req) => acceptSuggestionAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/assist/suggestions/discard', send((req) => discardSuggestionAsync({
      ...req.body, customer: req.actor,
    })));
    r.post('/assist/draft-reply', send((req) => draftReplyAsync({
      ...req.body, customer: req.actor, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.post('/assist/summarise', send((req) => summariseDocumentAsync({
      ...req.body, customer: req.actor, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.post('/assist/draft-from-template', send((req) => draftFromTemplateAsync({
      ...req.body, customer: req.actor, gateways: mockRegistry, storeId: req.storeId,
    })));

    /* --- PRD-AI-005 document checks, PRD-AI-006 to PRD-AI-008 the models --- */
    r.post('/documents/read', send((req) => readDocumentAsync({
      ...req.body, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.post('/documents/check-id', send((req) => checkIdentityDocumentAsync({
      ...req.body, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.get('/documents/checks', gated(ASSIST_USE, (req) => documentChecksAsync({
      status: req.query.status ?? null, type: req.query.type ?? null,
    })));
    r.post('/documents/checks/decide', send((req) => decideCheckAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/models/results', gated(GOVERNANCE_VIEW, (req) => modelResultsAsync({
      model: req.query.model ?? null, entityName: req.query.entityName ?? null,
    })));
    r.post('/models/forecast', gated(GOVERNANCE_MANAGE, (req) => runForecastAsync({
      ...req.body, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.get('/models/forecasts', gated(GOVERNANCE_VIEW, (req) => forecastsAsync({
      period: req.query.period ?? null,
    })));
    r.post('/models/inspect', send((req) => inspectPhotoAsync({
      ...req.body, gateways: mockRegistry, storeId: req.storeId,
    })));
    r.post('/models/inspect/decide', send((req) => decideFindingAsync({
      ...req.body, customer: req.actor,
    })));

    /* --- PRD-AI-010 governance --- */
    r.get('/governance/register', send((req) => registerAsync({
      customer: req.actor, period: req.query.period ?? null, storeId: req.storeId,
    })));
    r.post('/governance/register', send((req) => saveRegisterEntryAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/governance/bias-report', send((req) => linkBiasReportAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/governance/use-log', gated(GOVERNANCE_VIEW, (req) => aiUseLogAsync({
      feature: req.query.feature ?? null, entityName: req.query.entityName ?? null,
    })));
    r.get('/governance/sending-allowed', gated(GOVERNANCE_VIEW, (req) => sendingAllowedAsync({
      feature: req.query.feature,
      dataCategory: req.query.dataCategory,
      countryCode: req.query.countryCode ?? null,
      storeId: req.storeId,
    })));
    r.get('/governance/disclosure', send(() => ({
      ok: true, disclosure: disclosure(), label: generatedLabel(),
    })));

    /* --- the module's own facts --- */
    r.get('/keys', send(() => keyCatalogueAsync()));
    r.get('/states', send(() => ({
      ok: true,
      'SM-AI-01': { states: Object.values(CONVERSATION_STATE) },
      'SM-AI-02': { states: Object.values(DRAFT_STATE) },
      'SM-AI-03': { states: Object.values(SUGGESTION_STATE) },
      'SM-AI-04': { states: Object.values(CHECK_STATE), identityResults: IDENTITY_RESULTS },
    })));

    ctx.addRouter('/api/ai', r);

    /* ---------------------------------------- what the module declares -------------- */
    ctx.declare({
      built: true,
      features: AI_FEATURES,
      heldFeatures: {},
      note: 'the assistant answers only from approved answers and published topics and says it has no answer rather than guess; pre-translation fills a form and nothing else; a description, a price, an image, a draft, a read field, an identity result, a defect and a score are all suggestions that a person accepts or decides; the fraud threshold is the payment module\'s and eligibility the search module\'s; every provider is a mock, because the source names none',
      contracts: ['IC-AI-01', 'IC-AI-02', 'IC-AI-03', 'IC-AI-04', 'IC-AI-05'],
      overrides: [],
      actionFilters: ['Admin ArtificialIntelligenceController.GenerateMetaTags'],
      providesTo: ['IC-DOC-06', 'IC-SRC-04'],
      consumes: ['IC-CRM-02', 'IC-CRM-04', 'IC-CHN-04', 'IC-TRK-06', 'IC-PLT-02', 'IC-PLT-09', 'IC-ADM-08'],
      scoringFeatures: SCORING_FEATURES,
      notStatedInSource: notStatedInSource(),
      permissions: [
        CHATBOT_VIEW, CHATBOT_MANAGE, TRANSLATION_APPROVE, DRAFTING_USE, ASSIST_USE,
        GOVERNANCE_VIEW, GOVERNANCE_MANAGE,
      ],
      auditEvents: ['AUD-AI-001', 'AUD-AI-002', 'AUD-AI-003', 'AUD-AI-004', 'AUD-AI-005'],
    });
  },
});
