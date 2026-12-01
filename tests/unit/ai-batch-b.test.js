// PRD-AI-001 AI translation, PRD-AI-002 AI listing assistance, PRD-AI-004 drafting and
// summarisation, PRD-AI-009 contract and letter drafting.
// One test per acceptance criterion, named by the AC ID.
//
// Everything here is a suggestion (BR-AI-002): the record changes when a person accepts it, and
// the AI use log records the acceptance, not the generation. PRD-PLT-025 owns translation status.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { mockRegistry, setMockHealth } from '../../packages/mocks/src/index.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { runActionFilters, extensionRegister } from '../../packages/server/src/core/providers.js';
import {
  preTranslateAsync, preTranslateResourcesAsync, acceptResourceAsync, resourceReviewAsync,
  saveTranslationAsync, approveDraftAsync, rejectDraftAsync, draftsAsync,
  DRAFT_STATE, NATIVE_ENTITY_TYPES, PACK_ENTITY_TYPES,
} from '../../packages/server/src/plugins/product-ai/services/translation.js';
import {
  generateDescriptionAsync, generateMetaTagsAsync, suggestPriceAsync, qualityFlagsAsync,
  generateImageAsync, acceptSuggestionAsync, discardSuggestionAsync, draftReplyAsync,
  summariseDocumentAsync, draftFromTemplateAsync, SUGGESTION_STATE,
} from '../../packages/server/src/plugins/product-ai/services/listing.js';
import { aiUseLogAsync } from '../../packages/server/src/plugins/product-ai/services/governance.js';

let api;
let admin;
let english;
let chichewa;

const now = () => new Date().toISOString();

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 10; n += 1) {
    await saveSettingAsync(`productfeature.prd-ai-${String(n).padStart(3, '0')}`, true, 0);
  }
  admin = await api.actorAsync(SESSIONS.admin);
  const languages = await repository('Language').getAllAsync(() => true);
  english = languages.find((l) => /^en/i.test(l.languageCulture ?? l.name ?? '')) ?? languages[0];
  chichewa = languages.find((l) => Number(l.id) !== Number(english.id))
    ?? await repository('Language').insertAsync({
      name: 'Chichewa', languageCulture: 'ny-MW', published: true,
    });
  // the native pre-translation settings
  await saveSettingAsync('translationsettings.allowpretranslate', true, 0);
  await saveSettingAsync('translationsettings.translatefromlanguageid', english.id, 0);
  await saveSettingAsync('translationsettings.nottranslatelanguages', [], 0);
  await saveSettingAsync('translationsettings.translationserviceid', 'Google.Translate', 0);
  await saveSettingAsync('translationsettings.googleapikey', 'a-key-on-this-instance', 0);
  // the native AI generation settings
  await saveSettingAsync('artificialintelligencesettings.enabled', true, 0);
  await saveSettingAsync('artificialintelligencesettings.providertype', 'Gemini', 0);
  await saveSettingAsync('artificialintelligencesettings.allowproductdescriptiongeneration', true, 0);
  await saveSettingAsync('artificialintelligencesettings.allowmetatitlegeneration', true, 0);
  await saveSettingAsync('artificialintelligencesettings.allowmetakeywordsgeneration', true, 0);
  await saveSettingAsync('artificialintelligencesettings.allowmetadescriptiongeneration', true, 0);
  setMockHealth('Ai.LanguageModel', 'healthy');
  setMockHealth('Ai.ImageGeneration', 'healthy');
});
after(() => {
  setMockHealth('Ai.LanguageModel', 'healthy');
  setMockHealth('Ai.ImageGeneration', 'healthy');
  api?.stop();
});

async function productAsync({ name, price = 1000, categoryIds = [], specifications = {} }) {
  return repository('Product').insertAsync({
    name,
    shortDescription: `${name} in short`,
    sku: `AI-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    price,
    published: true,
    categoryIds,
    specifications,
    createdOnUtc: now(),
    storeId: 1,
  });
}

/* ====================================================== PRD-AI-001 ==================== */

describe('PRD-AI-001 AI translation', () => {
  test('AC-AI-001-01-01', async () => {
    // "TranslationSettings.AllowPreTranslate is on, TranslateFromLanguageId is set and the DeepL or
    //  Google key is entered, when an editor asks for pre-translation on the product edit page,
    //  then empty localized fields of every language not in NotTranslateLanguages are filled in
    //  the form; nothing is saved until the editor saves"
    const product = await productAsync({ name: 'A tea caddy' });
    const out = await preTranslateAsync({ entityType: 'Product', entityId: product.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.ok(out.filled.length > 0, 'the empty fields come back filled');
    assert.ok(out.filled.every((f) => Number(f.languageId) !== Number(english.id)),
      'the source language is not translated into itself');
    assert.equal(out.savedAnything, false, 'and nothing is saved');
    assert.equal(out.contract, 'IC-AI-05');
    assert.equal(out.rule, 'BR-AI-002');
    const stored = await repository('LocalizedProperty')
      .getAllAsync((p) => p.localeKeyGroup === 'Product' && Number(p.entityId) === Number(product.id));
    assert.deepEqual(stored, [], 'nothing was written to LocalizedProperty');
    // a language in NotTranslateLanguages is left out
    await saveSettingAsync('translationsettings.nottranslatelanguages', [chichewa.id], 0);
    const narrowed = await preTranslateAsync({
      entityType: 'Product', entityId: product.id, storeId: 1,
    });
    assert.equal(narrowed.filled.some((f) => Number(f.languageId) === Number(chichewa.id)), false,
      'a language on the do-not-translate list is skipped');
    await saveSettingAsync('translationsettings.nottranslatelanguages', [], 0);
    // and with pre-translation off nothing happens at all
    await saveSettingAsync('translationsettings.allowpretranslate', false, 0);
    const off = await preTranslateAsync({ entityType: 'Product', entityId: product.id, storeId: 1 });
    assert.equal(off.notAllowed, true);
    assert.deepEqual(off.filled, []);
    await saveSettingAsync('translationsettings.allowpretranslate', true, 0);
  });

  test('AC-AI-001-01-02', async () => {
    // "a localized field already has text, when pre-translation runs, then that field is not
    //  changed"
    const product = await productAsync({ name: 'A kettle' });
    await repository('LocalizedProperty').insertAsync({
      localeKeyGroup: 'Product',
      entityId: product.id,
      localeKey: 'Name',
      languageId: Number(chichewa.id),
      localeValue: 'Ketulo yomwe wolemba analemba',
    });
    const out = await preTranslateAsync({ entityType: 'Product', entityId: product.id, storeId: 1 });
    assert.equal(out.filled.some((f) => f.field === 'Name'
      && Number(f.languageId) === Number(chichewa.id)), false, 'that field is not refilled');
    assert.ok(out.leftAlone.some((f) => f.field === 'Name'
      && Number(f.languageId) === Number(chichewa.id)), JSON.stringify(out.leftAlone).slice(0, 250));
    const kept = await repository('LocalizedProperty')
      .getOneAsync((p) => p.localeKeyGroup === 'Product' && Number(p.entityId) === Number(product.id)
        && p.localeKey === 'Name' && Number(p.languageId) === Number(chichewa.id));
    assert.equal(kept.localeValue, 'Ketulo yomwe wolemba analemba', 'and its text is untouched');
  });

  test('AC-AI-001-01-03', async () => {
    // "the translation service returns an error for a language, when pre-translation runs, then the
    //  error is written to the system log, fields already translated keep their values and the form
    //  shows that errors occurred; for DeepL an unsupported language stops the run"
    const product = await productAsync({ name: 'A teapot' });
    setMockHealth('Google.Translate', 'failing');
    const out = await preTranslateAsync({ entityType: 'Product', entityId: product.id, storeId: 1 });
    assert.equal(out.errorsOccurred, true, JSON.stringify(out).slice(0, 300));
    assert.ok(out.errors.length > 0, 'the errors are reported to the form');
    const logs = await repository('Log').getAllAsync((l) => l.feature === 'PRD-AI-001');
    assert.ok(logs.length > 0, 'and written to the system log');
    setMockHealth('Google.Translate', 'healthy');
    // for DeepL an unsupported language stops the run
    await saveSettingAsync('translationsettings.translationserviceid', 'DeepL', 0);
    await saveSettingAsync('translationsettings.deeplauthkey', 'a-key-on-this-instance', 0);
    const deepLProvider = providers('DeepL')[0];
    const original = deepLProvider.translateAsync;
    deepLProvider.translateAsync = async () => ({ status: 'error', reason: 'unsupported target language' });
    const stopped = await preTranslateAsync({
      entityType: 'Product', entityId: product.id, storeId: 1,
    });
    assert.ok(stopped.runStopped, JSON.stringify(stopped).slice(0, 300));
    assert.equal(stopped.runStopped.service, 'DeepL');
    assert.match(stopped.runStopped.why, /does not support/);
    deepLProvider.translateAsync = original;
    await saveSettingAsync('translationsettings.translationserviceid', 'Google.Translate', 0);
  });

  test('AC-AI-001-02-01', async () => {
    // "the AI pack extension is installed, when an editor asks for pre-translation on a topic, blog
    //  post, news item, menu, message template or vendor edit page, then the same pre-fill rules as
    //  AC-AI-001-01-01 and 01-02 apply"
    assert.deepEqual(PACK_ENTITY_TYPES,
      ['Topic', 'BlogPost', 'NewsItem', 'Menu', 'MessageTemplate', 'Vendor']);
    const topic = await repository('Topic').insertAsync({
      systemName: `AiTopic${Date.now().toString(36)}`,
      title: 'About our post offices',
      body: 'We have 180 post offices.',
      published: true,
      storeId: 1,
    });
    const out = await preTranslateAsync({ entityType: 'Topic', entityId: topic.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.entityTypeFromPack, true);
    assert.equal(out.entityTypeIsNative, false);
    assert.ok(out.filled.length > 0, 'the same pre-fill applies');
    assert.equal(out.savedAnything, false);
    // and a field that already has text is still left alone
    await repository('LocalizedProperty').insertAsync({
      localeKeyGroup: 'Topic',
      entityId: topic.id,
      localeKey: 'Title',
      languageId: Number(chichewa.id),
      localeValue: 'Za ma positi ofesi athu',
    });
    const again = await preTranslateAsync({ entityType: 'Topic', entityId: topic.id, storeId: 1 });
    assert.ok(again.leftAlone.some((f) => f.field === 'Title'
      && Number(f.languageId) === Number(chichewa.id)));
    // the native types are still the native ones
    assert.ok(NATIVE_ENTITY_TYPES.includes('Product'));
  });

  test('AC-AI-001-02-02', async () => {
    // "a language pack lacks resource strings present in the source language, when an editor runs
    //  resource pre-translation, then the missing strings are pre-filled into a review list; none
    //  is saved as a locale resource until the editor accepts it"
    const name = `Ai.Test.Resource.${Date.now().toString(36)}`;
    await repository('LocaleStringResource').insertAsync({
      resourceName: name, resourceValue: 'A string only English has', languageId: Number(english.id),
    });
    const before = await repository('LocaleStringResource')
      .getAllAsync((r) => r.resourceName === name && Number(r.languageId) === Number(chichewa.id));
    assert.deepEqual(before, [], 'the other language does not have it');
    const out = await preTranslateResourcesAsync({ languageId: chichewa.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 250));
    assert.equal(out.nothingSavedUntilAccepted, true);
    assert.equal(out.savedAsLocaleResources, 0, 'nothing became a locale resource');
    const row = out.reviewList.find((r) => r.resourceName === name);
    assert.ok(row, JSON.stringify(out.reviewList).slice(0, 250));
    assert.equal(row.accepted, false);
    const stillMissing = await repository('LocaleStringResource')
      .getAllAsync((r) => r.resourceName === name && Number(r.languageId) === Number(chichewa.id));
    assert.deepEqual(stillMissing, []);
    // the editor accepts it, and now it is a locale resource
    const accepted = await acceptResourceAsync({ reviewId: row.id, customer: admin, storeId: 1 });
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 250));
    const saved = await repository('LocaleStringResource')
      .getOneAsync((r) => r.resourceName === name && Number(r.languageId) === Number(chichewa.id));
    assert.ok(saved, 'it is saved now');
    assert.equal(saved.resourceValue, row.value);
  });

  test('AC-AI-001-03-01', async () => {
    // "the approval step is on for an entity type, when an editor saves an AI-filled translation,
    //  then it is held as an AiTranslationDraft (SM-AI-02); the storefront keeps showing the
    //  current text until a user with AI.Core.Translation.Approve approves it, which writes it to
    //  the native LocalizedProperty and calls IC-PLT-09 SetStatus so the PLT-025 translation status
    //  becomes Checked; approval is audited"
    await saveSettingAsync('aisettings.translationapprovalentitytypes', ['Product'], 0);
    const product = await productAsync({ name: 'A tea tray' });
    await repository('LocalizedProperty').insertAsync({
      localeKeyGroup: 'Product',
      entityId: product.id,
      localeKey: 'Name',
      languageId: Number(chichewa.id),
      localeValue: 'the text the storefront shows now',
    });
    const held = await saveTranslationAsync({
      entityType: 'Product',
      entityId: product.id,
      languageId: chichewa.id,
      field: 'Name',
      value: 'a new machine translation',
      customer: admin,
      storeId: 1,
    });
    assert.equal(held.held, true, JSON.stringify(held).slice(0, 250));
    assert.equal(held.status, DRAFT_STATE.Pending);
    assert.equal(held.writtenToLocalizedProperty, false);
    assert.equal(held.storefrontValue, 'the text the storefront shows now');
    assert.equal(held.storefrontUnchanged, true);
    assert.equal(held.stateModel, 'SM-AI-02');
    // only a holder of the approval permission may approve
    const refused = await approveDraftAsync({
      draftId: held.draft.id, customer: await api.actorAsync(SESSIONS.buyer), storeId: 1,
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Translation.Approve');
    const approved = await approveDraftAsync({
      draftId: held.draft.id, customer: admin, storeId: 1,
    });
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 300));
    assert.equal(approved.status, DRAFT_STATE.Approved);
    assert.equal(approved.writtenToLocalizedProperty, true);
    assert.equal(approved.translationStatus, 'Checked');
    assert.equal(approved.translationStatusOwner, 'PRD-PLT-025');
    assert.equal(approved.contract, 'IC-PLT-09');
    assert.equal(approved.rule, 'BR-PLT-090');
    const property = await repository('LocalizedProperty')
      .getOneAsync((p) => p.localeKeyGroup === 'Product' && Number(p.entityId) === Number(product.id)
        && p.localeKey === 'Name' && Number(p.languageId) === Number(chichewa.id));
    assert.equal(property.localeValue, 'a new machine translation', 'the storefront text changed now');
    const status = await repository('TranslationStatus')
      .getOneAsync((r) => r.entityName === 'Product' && Number(r.entityId) === Number(product.id)
        && Number(r.languageId) === Number(chichewa.id));
    assert.equal(status.status, 'Checked', 'and PLT-025 keeps the status');
    const trail = await auditTrailAsync({ entity: 'AiTranslationDraft', entityId: held.draft.id });
    assert.ok(trail.some((e) => e.event === 'AUD-AI-002'), JSON.stringify(trail).slice(0, 250));
    // a rejection is audited the same way and writes nothing
    const second = await saveTranslationAsync({
      entityType: 'Product',
      entityId: product.id,
      languageId: chichewa.id,
      field: 'ShortDescription',
      value: 'another machine translation',
      customer: admin,
      storeId: 1,
    });
    const rejected = await rejectDraftAsync({
      draftId: second.draft.id, reason: 'the wording is wrong', customer: admin, storeId: 1,
    });
    assert.equal(rejected.status, DRAFT_STATE.Rejected, JSON.stringify(rejected).slice(0, 250));
    assert.equal(rejected.writtenToLocalizedProperty, false);
    const pending = await draftsAsync({ status: DRAFT_STATE.Pending, entityType: 'Product' });
    assert.equal(pending.some((d) => d.id === second.draft.id), false);
  });

  test('AC-AI-001-03-02', async () => {
    // "the approval step is off, when an editor saves an AI-filled translation, then it is saved to
    //  LocalizedProperty at once, as in native nopCommerce, and its PLT-025 translation status is
    //  Unchecked; AI keeps no translation status of its own"
    await saveSettingAsync('aisettings.translationapprovalentitytypes', [], 0);
    const product = await productAsync({ name: 'A tea strainer' });
    const saved = await saveTranslationAsync({
      entityType: 'Product',
      entityId: product.id,
      languageId: chichewa.id,
      field: 'Name',
      value: 'a machine translation saved at once',
      customer: admin,
      storeId: 1,
    });
    assert.equal(saved.held, false, JSON.stringify(saved).slice(0, 250));
    assert.equal(saved.writtenToLocalizedProperty, true);
    assert.equal(saved.aiKeepsNoTranslationStatus, true);
    assert.equal(saved.translationStatusOwner, 'PRD-PLT-025');
    const property = await repository('LocalizedProperty')
      .getOneAsync((p) => p.localeKeyGroup === 'Product' && Number(p.entityId) === Number(product.id)
        && p.localeKey === 'Name' && Number(p.languageId) === Number(chichewa.id));
    assert.equal(property.localeValue, 'a machine translation saved at once');
    const status = await repository('TranslationStatus')
      .getOneAsync((r) => r.entityName === 'Product' && Number(r.entityId) === Number(product.id)
        && Number(r.languageId) === Number(chichewa.id));
    assert.equal(status.status, 'Unchecked', 'the status is Unchecked');
    const drafts = await draftsAsync({ entityType: 'Product' });
    assert.equal(drafts.some((d) => Number(d.entityId) === Number(product.id)
      && d.propertyName === 'Name' && d.status === DRAFT_STATE.Pending), false, 'no draft was held');
  });
});

/* ====================================================== PRD-AI-002 ==================== */

describe('PRD-AI-002 AI listing assistance', () => {
  test('AC-AI-002-01-01', async () => {
    // "ArtificialIntelligenceSettings.Enabled and AllowProductDescriptionGeneration are on and a
    //  provider is set, when a user with Catalog.ProductsCreateEditDelete opens the description
    //  generator, enters keywords and tone and generates, then the generated text is shown in the
    //  popup and is written to the product only when the user saves"
    const product = await productAsync({ name: 'A cast iron teapot' });
    const refused = await generateDescriptionAsync({
      productId: product.id, keywords: 'cast iron', customer: await api.actorAsync(SESSIONS.buyer), gateways: mockRegistry,
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Catalog.ProductsCreateEditDelete');
    const generated = await generateDescriptionAsync({
      productId: product.id,
      keywords: 'cast iron, keeps tea hot',
      tone: 'warm',
      customer: admin,
      gateways: mockRegistry,
    });
    assert.equal(generated.ok, true, JSON.stringify(generated).slice(0, 300));
    assert.equal(generated.shownInPopup, true);
    assert.ok(generated.text.length > 0);
    assert.equal(generated.writtenToProduct, false, 'not written until the user saves');
    assert.equal(generated.label.messageKey, 'Ai.GeneratedLabel');
    assert.equal(generated.stateModel, 'SM-AI-03');
    const before = await repository('Product').getByIdAsync(product.id);
    assert.notEqual(before.fullDescription, generated.text);
    // the user saves: now it is on the product, and the use is logged
    const accepted = await acceptSuggestionAsync({
      suggestionId: generated.suggestion.id, customer: admin, storeId: 1,
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 300));
    assert.equal(accepted.status, SUGGESTION_STATE.Accepted);
    const after = await repository('Product').getByIdAsync(product.id);
    assert.equal(after.fullDescription, generated.text, 'the product has it now');
    assert.equal(accepted.auditEvent, 'AUD-AI-003');
    const log = await aiUseLogAsync({ feature: 'PRD-AI-002' });
    assert.ok(log.some((l) => Number(l.entityId) === Number(product.id)));
  });

  test('AC-AI-002-01-02', async () => {
    // "the provider returns an error, when generation is requested, then the AI pack shows message
    //  Ai.GenerationFailed and keeps the save button disabled; native nopCommerce instead places
    //  the error text in the description field, which could then be saved"
    const product = await productAsync({ name: 'A broken kettle' });
    setMockHealth('Ai.LanguageModel', 'failing');
    const failed = await generateDescriptionAsync({
      productId: product.id, keywords: 'anything', customer: admin, gateways: mockRegistry,
    });
    assert.equal(failed.ok, false, JSON.stringify(failed).slice(0, 300));
    assert.equal(failed.messageKey, 'Ai.GenerationFailed');
    assert.match(failed.message, /could not be generated/);
    assert.equal(failed.saveEnabled, false, 'the save button stays disabled');
    assert.equal(failed.errorTextInDescriptionField, false);
    assert.match(failed.nativeBehaviour, /native nopCommerce places the error text/);
    const unchanged = await repository('Product').getByIdAsync(product.id);
    assert.equal(unchanged.fullDescription ?? null, null, 'nothing reached the description');
    setMockHealth('Ai.LanguageModel', 'healthy');
  });

  test('AC-AI-002-02-01', async () => {
    // "AllowMetaTitleGeneration, AllowMetaKeywordsGeneration and AllowMetaDescriptionGeneration are
    //  on, when a user generates meta tags for a product, category, manufacturer, blog post, news
    //  item, topic or vendor, then only meta fields that are empty are filled; a news item is
    //  supported only where the bundled Misc.News plugin is installed, through its consumer of
    //  MetaTagsGeneratingEvent"
    const product = await repository('Product').insertAsync({
      name: 'A meta teapot',
      sku: 'AI-META-1',
      price: 100,
      published: true,
      metaTitle: 'A title someone already wrote',
      createdOnUtc: now(),
      storeId: 1,
    });
    const out = await generateMetaTagsAsync({
      entityType: 'Product', entityId: product.id, customer: admin, gateways: mockRegistry,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.emptyFieldsOnly, true);
    assert.equal(out.filled.some((f) => f.field === 'MetaTitle'), false, 'the filled one is left');
    assert.ok(out.leftAlone.some((f) => f.field === 'MetaTitle' && /already has text/.test(f.why)));
    assert.ok(out.filled.some((f) => f.field === 'MetaDescription'), 'the empty ones are filled');
    assert.equal(out.writtenToEntity, false);
    assert.equal(out.nativeEvent, 'MetaTagsGeneratingEvent');
    // a news item only where the bundled plugin is installed
    const newsItem = await repository('NewsItem').insertAsync({
      title: 'A post office opened', full: 'The new office is open.', published: true, storeId: 1,
    });
    await saveSettingAsync('misc.news.installed', false, 0);
    const withoutPlugin = await generateMetaTagsAsync({
      entityType: 'NewsItem', entityId: newsItem.id, customer: admin, gateways: mockRegistry,
    });
    assert.equal(withoutPlugin.denied, undefined, JSON.stringify(withoutPlugin).slice(0, 250));
    assert.equal(withoutPlugin.pluginNotInstalled, 'Misc.News', JSON.stringify(withoutPlugin).slice(0, 250));
    assert.equal(withoutPlugin.nativeEvent, 'MetaTagsGeneratingEvent');
    await saveSettingAsync('misc.news.installed', true, 0);
    const withPlugin = await generateMetaTagsAsync({
      entityType: 'NewsItem', entityId: newsItem.id, customer: admin, gateways: mockRegistry,
    });
    assert.equal(withPlugin.ok, true, JSON.stringify(withPlugin).slice(0, 250));
  });

  test('AC-AI-002-02-02', async () => {
    // "a user lacks the native create-edit-delete permission for that entity type, when they call
    //  meta-tag generation, then the call is refused by the AI pack action filter and nothing is
    //  sent to the provider"
    const product = await productAsync({ name: 'A guarded teapot' });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const refused = await generateMetaTagsAsync({
      entityType: 'Product', entityId: product.id, customer: buyer, gateways: mockRegistry,
    });
    assert.equal(refused.denied, true, JSON.stringify(refused).slice(0, 250));
    assert.equal(refused.permission, 'Catalog.ProductsCreateEditDelete');
    assert.equal(refused.refusedByActionFilter, true);
    assert.equal(refused.sentToProvider, false, 'nothing is sent to the provider');
    assert.equal(refused.rule, 'BR-AI-004');
    // the filter itself is in the extension register and runs on the native action
    const register = extensionRegister()
      .filter((e) => e.target === 'Admin ArtificialIntelligenceController.GenerateMetaTags');
    assert.equal(register.length, 1, JSON.stringify(register).slice(0, 250));
    assert.equal(register[0].owner, 'Product.AI');
    assert.equal(register[0].feature, 'PRD-AI-002');
    assert.equal(register[0].rule, 'BR-AI-004');
    const filtered = await runActionFilters('Admin ArtificialIntelligenceController.GenerateMetaTags', {
      entityType: 'Product', customer: buyer,
    });
    assert.equal(filtered.ok, false, JSON.stringify(filtered).slice(0, 250));
    const allowed = await runActionFilters('Admin ArtificialIntelligenceController.GenerateMetaTags', {
      entityType: 'Product', customer: admin,
    });
    assert.equal(allowed.ok, true);
  });

  test('AC-AI-002-03-01', async () => {
    // "at least the minimum number of comparable products (setting, default not stated) exist in
    //  the same category, region and season window, when a seller asks for a price suggestion, then
    //  a suggested price is shown with the number of comparables and their price range; the product
    //  price changes only if the seller saves it"
    const category = await repository('Category').insertAsync({ name: 'Teapots', published: true, storeId: 1 });
    const mine = await productAsync({ name: 'My teapot', price: 100, categoryIds: [category.id] });
    for (const price of [900, 1000, 1100]) {
      // eslint-disable-next-line no-await-in-loop
      await productAsync({ name: `A comparable teapot at ${price}`, price, categoryIds: [category.id] });
    }
    await saveSettingAsync('aisettings.comparablesminimum', null, 0);
    const notConfigured = await suggestPriceAsync({ productId: mine.id, customer: admin, storeId: 1 });
    assert.equal(notConfigured.notConfigured, true, 'the minimum is not stated in the source');
    assert.equal(notConfigured.setting, 'aisettings.comparablesminimum');
    await saveSettingAsync('aisettings.comparablesminimum', 3, 0);
    const suggested = await suggestPriceAsync({ productId: mine.id, customer: admin, storeId: 1 });
    assert.equal(suggested.priceSuggested, true, JSON.stringify(suggested).slice(0, 300));
    assert.equal(suggested.comparables, 3, 'with the number of comparables');
    assert.deepEqual(suggested.priceRange, { lowest: 900, highest: 1100 }, 'and their price range');
    assert.equal(suggested.suggestedPrice, 1000);
    assert.equal(suggested.priceChanged, false, 'the price changes only if the seller saves');
    const before = await repository('Product').getByIdAsync(mine.id);
    assert.equal(before.price, 100);
    const accepted = await acceptSuggestionAsync({
      suggestionId: suggested.suggestion.id, customer: admin, storeId: 1,
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 250));
    const after = await repository('Product').getByIdAsync(mine.id);
    assert.equal(after.price, 1000, 'now the price is the suggested one');
  });

  test('AC-AI-002-03-02', async () => {
    // "fewer comparable products than the minimum exist, when a seller asks for a price suggestion,
    //  then message Ai.NotEnoughData is shown and no price is suggested"
    const lonelyCategory = await repository('Category').insertAsync({ name: 'Rare teaware', published: true, storeId: 1 });
    const product = await productAsync({ name: 'A rare teapot', price: 5000, categoryIds: [lonelyCategory.id] });
    await saveSettingAsync('aisettings.comparablesminimum', 3, 0);
    const out = await suggestPriceAsync({ productId: product.id, customer: admin, storeId: 1 });
    assert.equal(out.priceSuggested, false, JSON.stringify(out).slice(0, 250));
    assert.equal(out.messageKey, 'Ai.NotEnoughData');
    assert.match(out.message, /not enough comparable products/);
    assert.equal(out.comparables, 0);
    assert.equal(out.minimum, 3);
  });

  test('AC-AI-002-04-01', async () => {
    // "value rules exist for the category (CAT-005 attribute schemas), when a quality check runs on
    //  a product, then values outside the expected range or inconsistent with another attribute are
    //  listed as flags; saving is not blocked"
    const { saveSchemaAsync, decideSchemaVersionAsync } = await import('../../packages/server/src/plugins/product-cat/services/schema.js');
    const category = await repository('Category').insertAsync({ name: 'Weighed goods', published: true, storeId: 1 });
    // the PRD gives Misc.Catalogue.Schema.CreateEditDelete and .Approve to Administrators
    const version = await saveSchemaAsync({
      categoryId: category.id,
      requiredSpecificationAttributeIds: [],
      requiredFields: [],
      valueRules: [
        { attribute: 'weightKg', minimum: 1, maximum: 50 },
        { attribute: 'netWeightKg', consistentWith: 'weightKg' },
      ],
      customer: admin,
      actor: 'admin@example.com',
      storeId: 1,
    });
    assert.equal(version.ok, true, JSON.stringify(version).slice(0, 250));
    // BR-CAT-009: a schema change is approved by someone other than the person who made it
    const approver = await api.actorAsync(SESSIONS.approver);
    const approved = await decideSchemaVersionAsync({
      versionId: version.version.id,
      decision: 'approve',
      customer: approver,
      actor: approver.email,
      storeId: 1,
    });
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 250));
    const product = await productAsync({
      name: 'A heavy sack',
      categoryIds: [category.id],
      specifications: { weightKg: 80, netWeightKg: 95 },
    });
    const flags = await qualityFlagsAsync({ productId: product.id, storeId: 1 });
    assert.equal(flags.ok, true, JSON.stringify(flags).slice(0, 300));
    assert.equal(flags.valueRulesOwner, 'PRD-CAT-005');
    assert.equal(flags.valueRulesConfigured, true);
    assert.ok(flags.flags.some((f) => f.attribute === 'weightKg' && /above the expected range/.test(f.kind)),
      JSON.stringify(flags.flags).slice(0, 300));
    assert.ok(flags.flags.some((f) => f.attribute === 'netWeightKg' && /inconsistent/.test(f.kind)));
    assert.equal(flags.savingBlocked, false, 'saving is not blocked');
    // a product inside the rules has no flags
    const fine = await productAsync({
      name: 'A reasonable sack',
      categoryIds: [category.id],
      specifications: { weightKg: 25, netWeightKg: 24 },
    });
    const none = await qualityFlagsAsync({ productId: fine.id, storeId: 1 });
    assert.deepEqual(none.flags, []);
  });

  test('AC-AI-002-05-01', async () => {
    // "an image-generation provider is configured, when a seller generates an image from the
    //  description, then the image is shown for review with the label Ai.GeneratedLabel and becomes
    //  a product picture only when the seller accepts it"
    const product = await productAsync({ name: 'A photogenic teapot' });
    await saveSettingAsync('aisettings.imagegenerationprovider', null, 0);
    const notConfigured = await generateImageAsync({
      productId: product.id, customer: admin, gateways: mockRegistry,
    });
    assert.equal(notConfigured.notConfigured, true, 'no provider is named in any source');
    assert.equal(notConfigured.setting, 'aisettings.imagegenerationprovider');
    await saveSettingAsync('aisettings.imagegenerationprovider', 'Ai.ImageGeneration', 0);
    const generated = await generateImageAsync({
      productId: product.id, prompt: 'a cast iron teapot on a table', customer: admin, gateways: mockRegistry,
    });
    assert.equal(generated.ok, true, JSON.stringify(generated).slice(0, 300));
    assert.equal(generated.shownForReview, true);
    assert.equal(generated.label.messageKey, 'Ai.GeneratedLabel');
    assert.equal(generated.becomesAPictureOnlyWhenAccepted, true);
    assert.equal(generated.pictureId, null, 'it is not a product picture yet');
    const picturesBefore = await repository('ProductPicture')
      .getAllAsync((p) => Number(p.productId) === Number(product.id));
    assert.deepEqual(picturesBefore, []);
    const accepted = await acceptSuggestionAsync({
      suggestionId: generated.suggestion.id, customer: admin, storeId: 1,
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 300));
    assert.ok(accepted.pictureId, 'now it is a picture');
    assert.equal(accepted.uploadCheckedBy, 'PRD-ADM-008', 'and it went through the upload check');
    const picturesAfter = await repository('ProductPicture')
      .getAllAsync((p) => Number(p.productId) === Number(product.id));
    assert.equal(picturesAfter.length, 1);
    // a discarded suggestion changes nothing
    const second = await generateImageAsync({
      productId: product.id, customer: admin, gateways: mockRegistry,
    });
    const discarded = await discardSuggestionAsync({
      suggestionId: second.suggestion.id, customer: admin,
    });
    assert.equal(discarded.status, SUGGESTION_STATE.Discarded);
    assert.equal(discarded.recordChanged, false);
    const picturesStill = await repository('ProductPicture')
      .getAllAsync((p) => Number(p.productId) === Number(product.id));
    assert.equal(picturesStill.length, 1);
  });
});

/* ====================================================== PRD-AI-004 and PRD-AI-009 ==== */

describe('PRD-AI-004 drafting and summarisation, PRD-AI-009 contract drafting', () => {
  test('AC-AI-004-01-01', async () => {
    // "drafting is enabled and the agent holds AI.Core.Drafting.Use, when the agent asks for a
    //  draft on a ticket, then a draft labelled Ai.GeneratedLabel is placed in the reply box;
    //  nothing is sent until the agent sends it"
    const ticket = await repository('SupportTicket').insertAsync({
      subject: 'Where is my parcel?',
      body: 'I ordered a week ago and nothing has arrived.',
      status: 'Open',
      createdOnUtc: now(),
      storeId: 1,
    });
    const refused = await draftReplyAsync({
      ticketId: ticket.id, customer: await api.actorAsync(SESSIONS.buyer), gateways: mockRegistry,
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Drafting.Use');
    // the PRD role catalogue gives AI.Core.Drafting.Use to Administrators
    const drafted = await draftReplyAsync({
      ticketId: ticket.id, customer: admin, gateways: mockRegistry,
    });
    assert.equal(drafted.ok, true, JSON.stringify(drafted).slice(0, 300));
    assert.equal(drafted.placedInReplyBox, true);
    assert.equal(drafted.label.messageKey, 'Ai.GeneratedLabel');
    assert.equal(drafted.sent, false, 'nothing is sent until the agent sends it');
    assert.ok(drafted.draft.length > 0);
    assert.equal(drafted.stateModel, 'SM-AI-03');
    const messages = await repository('TicketMessage')
      .getAllAsync((m) => Number(m.ticketId) === Number(ticket.id));
    assert.equal(messages.some((m) => m.body === drafted.draft), false, 'and the ticket has no reply');
  });

  test('AC-AI-004-02-01', async () => {
    // "a document is stored in the DOC module, when a user with AI.Core.Drafting.Use asks for a
    //  summary, then a summary labelled Ai.GeneratedLabel is stored linked to the document; the
    //  document itself is not changed"
    const document = await repository('Document').insertAsync({
      title: 'A supply agreement',
      fileName: 'supply-agreement.pdf',
      createdOnUtc: now(),
      storeId: 1,
    });
    const summarised = await summariseDocumentAsync({
      documentId: document.id, customer: admin, gateways: mockRegistry,
    });
    assert.equal(summarised.ok, true, JSON.stringify(summarised).slice(0, 300));
    assert.equal(summarised.linkedToDocumentId, document.id);
    assert.equal(summarised.label.messageKey, 'Ai.GeneratedLabel');
    assert.equal(summarised.documentChanged, false, 'the document itself is not changed');
    assert.ok(summarised.summary.length > 0);
    const stored = await repository('AiSuggestion').getByIdAsync(summarised.suggestion.id);
    assert.equal(stored.entityName, 'Document');
    assert.equal(Number(stored.entityId), Number(document.id));
    assert.equal(stored.field, 'Summary');
  });

  test('AC-AI-009-01-01', async () => {
    // "a DOC-001 template exists and drafting is enabled, when a user with AI.Core.Drafting.Use
    //  enters the details and asks for a draft, then a draft labelled Ai.GeneratedLabel is created
    //  from the template; it is issued only after a person edits or approves it and issues it
    //  through DOC-001"
    const template = await repository('DocumentTemplate').insertAsync({
      code: 'SUPPLY-AGREEMENT',
      name: 'Supply agreement',
      body: 'This agreement is between %Buyer% and %Seller%.',
      createdOnUtc: now(),
      storeId: 1,
    });
    const refused = await draftFromTemplateAsync({
      templateId: template.id, details: {}, customer: await api.actorAsync(SESSIONS.buyer), gateways: mockRegistry,
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Drafting.Use');
    const drafted = await draftFromTemplateAsync({
      templateId: template.id,
      details: { Buyer: 'Malawi Post', Seller: 'A supplier' },
      customer: admin,
      gateways: mockRegistry,
    });
    assert.equal(drafted.ok, true, JSON.stringify(drafted).slice(0, 300));
    assert.equal(drafted.fromTemplate, 'Supply agreement');
    assert.equal(drafted.label.messageKey, 'Ai.GeneratedLabel');
    assert.equal(drafted.issued, false, 'AI issues nothing');
    assert.equal(drafted.issuedThrough, 'PRD-DOC-001');
    assert.equal(drafted.needsAPersonToEditOrApprove, true);
    assert.ok(drafted.draft.length > 0);
    const issued = await repository('IssuedDocument')
      .getAllAsync((d) => Number(d.templateId) === Number(template.id));
    assert.deepEqual(issued, [], 'nothing was issued');
  });
});
