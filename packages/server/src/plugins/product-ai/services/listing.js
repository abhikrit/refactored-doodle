// PRD-AI-002 AI listing assistance: the native description and meta-tag generation, the price
// suggestion, the quality flags and the generated image - and PRD-AI-004 / PRD-AI-009 drafting and
// summarisation, which are the same thing on a ticket, a document or a contract template.
//
// BR-AI-002: everything here is a suggestion. The record changes when a person accepts it
// (SM-AI-03), and only then is the use logged (AUD-AI-003).
// BR-AI-004: the native generation actions are allowed only to a user holding the native
// create-edit-delete permission of the entity concerned. The native admin action for meta tags has
// no permission attribute of its own, so the AI pack adds an action filter, which is listed in the
// ADM extension register.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { checkUploadAsync } from '../../product-adm/services/uploads.js';
import { logAiUseAsync, generatedLabel, featureEnabledAsync } from './governance.js';

const now = () => new Date().toISOString();
const suggestionRepo = () => repository('AiSuggestion');
const productRepo = () => repository('Product');

export const DRAFTING_USE = 'AI.Core.Drafting.Use';
export const ASSIST_USE = 'AI.Core.Assist.Use';
export const GENERATED_IMAGE_CONTEXT = 'ai-generated-image';

/** SM-AI-03. */
export const SUGGESTION_STATE = {
  Generated: 'Generated', Accepted: 'Accepted', Discarded: 'Discarded',
};

/**
 * BR-AI-004: the native create-edit-delete permission of each entity the AI pack generates for.
 * Only the names the source states are used. AC-AI-002-02-01 also names a manufacturer and a blog
 * post, but no source states their native permission name - in 5.00 the blog and news names moved
 * to the bundled plugins - so those two entity types are listed as "not stated in source" and
 * generation for them is refused rather than guessed at.
 */
export const NATIVE_PERMISSION = {
  Product: 'Catalog.ProductsCreateEditDelete',
  Category: 'Catalog.CategoriesCreateEditDelete',
  Topic: 'ContentManagement.TopicsCreateEditDelete',
  // the bundled Misc.News plugin's own permission (NewsDefaults.cs)
  NewsItem: 'News.Manage',
  Vendor: 'Customers.VendorsCreateEditDelete',
};

export const PERMISSION_NOT_STATED = ['Manufacturer', 'BlogPost'];

export const META_FIELDS = ['MetaTitle', 'MetaKeywords', 'MetaDescription'];

export const denied = (permission) => ({
  ok: false, denied: true, permission, nothingChanged: true, nothingSaved: true,
});

export const aiSettingsAsync = async (storeId = 1) => ({
  enabled: await getSettingAsync('artificialintelligencesettings.enabled', storeId, false),
  providerType: await getSettingAsync('artificialintelligencesettings.providertype', storeId, null),
  allowProductDescriptionGeneration: await getSettingAsync('artificialintelligencesettings.allowproductdescriptiongeneration', storeId, false),
  allowMetaTitleGeneration: await getSettingAsync('artificialintelligencesettings.allowmetatitlegeneration', storeId, false),
  allowMetaKeywordsGeneration: await getSettingAsync('artificialintelligencesettings.allowmetakeywordsgeneration', storeId, false),
  allowMetaDescriptionGeneration: await getSettingAsync('artificialintelligencesettings.allowmetadescriptiongeneration', storeId, false),
  logRequests: await getSettingAsync('artificialintelligencesettings.logrequests', storeId, false),
  requestTimeout: await getSettingAsync('artificialintelligencesettings.requesttimeout', storeId, 30),
});

export const suggestionsAsync = ({ feature = null, status = null, entityName = null } = {}) => suggestionRepo()
  .getAllAsync((s) => (feature === null || s.feature === feature)
    && (status === null || s.status === status)
    && (entityName === null || s.entityName === entityName));

/**
 * AC-AI-002-01-01 and 01-02: the description generator. The generated text is shown in the popup
 * and reaches the product only when the user saves; a provider error shows Ai.GenerationFailed and
 * the save button stays disabled - the AI pack never puts the error text in the description field,
 * which is what native nopCommerce does.
 */
export async function generateDescriptionAsync({
  productId, keywords = null, tone = null, customer = null, gateways = null, storeId = 1,
}) {
  const permission = NATIVE_PERMISSION.Product;
  if (!await authorizeAsync(permission, customer)) return denied(permission);
  const settings = await aiSettingsAsync(storeId);
  if (settings.enabled !== true || settings.allowProductDescriptionGeneration !== true) {
    return {
      ok: false,
      notAllowed: true,
      settings: ['artificialintelligencesettings.enabled', 'artificialintelligencesettings.allowproductdescriptiongeneration'],
      nothingSaved: true,
    };
  }
  if (!settings.providerType) {
    return {
      ok: false, notConfigured: true, setting: 'artificialintelligencesettings.providertype', nothingSaved: true,
    };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const model = gateways?.['Ai.LanguageModel'] ?? null;
  const answer = model?.generateTextAsync
    ? await model.generateTextAsync({
      subject: product.name, keywords, tone, storeId,
    }).catch((err) => ({ status: 'error', reason: err.message }))
    : { status: 'error', reason: 'no language-model provider is configured' };
  if (answer?.status !== 'answered' || !answer.text) {
    return {
      ok: false,
      messageKey: 'Ai.GenerationFailed',
      message: resource('Ai.GenerationFailed'),
      saveEnabled: false,
      errorTextInDescriptionField: false,
      nativeBehaviour: 'native nopCommerce places the error text in the description field, which could then be saved',
      nothingSaved: true,
      reason: answer?.reason ?? null,
    };
  }
  const suggestion = await suggestionRepo().insertAsync({
    feature: 'PRD-AI-002',
    entityName: 'Product',
    entityId: Number(productId),
    field: 'FullDescription',
    content: answer.text,
    status: SUGGESTION_STATE.Generated,
    createdBy: customer?.email ?? null,
    provider: answer.provider ?? settings.providerType,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    suggestion,
    shownInPopup: true,
    text: answer.text,
    writtenToProduct: false,
    saveEnabled: true,
    label: generatedLabel(),
    stateModel: 'SM-AI-03',
    rule: 'BR-AI-002',
  };
}

/**
 * AC-AI-002-02-01 and 02-02: meta-tag generation. Only empty meta fields are filled, and the call
 * is refused where the user does not hold the native create-edit-delete permission of that entity
 * type - which is the AI pack's action filter, because the native action has no permission
 * attribute of its own (BR-AI-004).
 */
export async function generateMetaTagsAsync({
  entityType, entityId, customer = null, gateways = null, storeId = 1,
}) {
  const permission = NATIVE_PERMISSION[entityType] ?? null;
  if (!permission) {
    return {
      ok: false,
      message: PERMISSION_NOT_STATED.includes(entityType)
        ? `no source states the native create-edit-delete permission name for a ${entityType}, so BR-AI-004 cannot be applied to it yet`
        : `${entityType} has no meta-tag generation`,
      permissionNotStatedInSource: PERMISSION_NOT_STATED.includes(entityType),
      entityTypes: Object.keys(NATIVE_PERMISSION),
      sentToProvider: false,
    };
  }
  if (!await authorizeAsync(permission, customer)) {
    return {
      ...denied(permission),
      refusedByActionFilter: true,
      sentToProvider: false,
      filter: 'the AI pack action filter on the native GenerateMetaTags action',
      listedInExtensionRegister: true,
      rule: 'BR-AI-004',
    };
  }
  // AC-AI-002-02-01: a news item only where the bundled Misc.News plugin is installed, through
  // its consumer of the native MetaTagsGeneratingEvent
  if (entityType === 'NewsItem') {
    const installed = await getSettingAsync('misc.news.installed', storeId, false);
    if (installed !== true) {
      return {
        ok: false,
        pluginNotInstalled: 'Misc.News',
        nativeEvent: 'MetaTagsGeneratingEvent',
        nothingSaved: true,
      };
    }
  }
  const settings = await aiSettingsAsync(storeId);
  const allowed = {
    MetaTitle: settings.allowMetaTitleGeneration === true,
    MetaKeywords: settings.allowMetaKeywordsGeneration === true,
    MetaDescription: settings.allowMetaDescriptionGeneration === true,
  };
  const entity = await repository(entityType).getByIdAsync(Number(entityId));
  if (!entity) return { ok: false, message: `no such ${entityType}` };
  const model = gateways?.['Ai.LanguageModel'] ?? null;
  const filled = [];
  const leftAlone = [];
  for (const field of META_FIELDS) {
    if (allowed[field] !== true) {
      leftAlone.push({ field, why: 'that generation is switched off' });
      continue;
    }
    const current = entity[field] ?? entity[field.charAt(0).toLowerCase() + field.slice(1)] ?? null;
    if (current) {
      // AC-AI-002-02-01: only empty meta fields are filled
      leftAlone.push({ field, why: 'that field already has text' });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const answer = model?.generateTextAsync
      ? await model.generateTextAsync({
        subject: entity.name ?? entity.title ?? entity.systemName, keywords: field, storeId,
      }).catch(() => null)
      : null;
    if (answer?.text) filled.push({ field, value: answer.text });
  }
  return {
    ok: true,
    entityType,
    entityId: Number(entityId),
    filled,
    leftAlone,
    emptyFieldsOnly: true,
    writtenToEntity: false,
    nativeEvent: 'MetaTagsGeneratingEvent',
    rule: 'BR-AI-002',
  };
}

/**
 * AC-AI-002-03-01 and 03-02: the price suggestion. It needs at least the configured number of
 * comparable products in the same category, region and season window; with fewer the answer is
 * Ai.NotEnoughData and no price is suggested. The product price changes only if the seller saves.
 */
export async function suggestPriceAsync({
  productId, region = null, seasonWindowDays = null, customer = null, storeId = 1,
}) {
  const permission = NATIVE_PERMISSION.Product;
  if (!await authorizeAsync(permission, customer)) return denied(permission);
  const minimum = await getSettingAsync('aisettings.comparablesminimum', storeId, null);
  if (minimum === null || minimum === undefined) {
    return {
      ok: false,
      notConfigured: true,
      setting: 'aisettings.comparablesminimum',
      why: 'the minimum number of comparable products is not stated in the source',
      priceSuggested: false,
    };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const categoryIds = (product.categoryIds ?? []).map(Number);
  const windowDays = seasonWindowDays === null ? null : Number(seasonWindowDays);
  const cutoff = windowDays === null ? null : Date.now() - windowDays * 86400000;
  const comparables = (await productRepo().getAllAsync((p) => Number(p.id) !== Number(productId)
    && p.published !== false
    && (p.categoryIds ?? []).some((c) => categoryIds.includes(Number(c)))
    && (region === null || (p.region ?? null) === region)
    && (cutoff === null || new Date(p.createdOnUtc ?? 0).getTime() >= cutoff)))
    .filter((p) => Number(p.price) > 0);
  if (comparables.length < Number(minimum)) {
    return {
      ok: true,
      priceSuggested: false,
      messageKey: 'Ai.NotEnoughData',
      message: resource('Ai.NotEnoughData'),
      comparables: comparables.length,
      minimum: Number(minimum),
    };
  }
  const prices = comparables.map((p) => Number(p.price)).sort((a, b) => a - b);
  const middle = prices.length % 2 === 0
    ? (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2
    : prices[(prices.length - 1) / 2];
  const suggestion = await suggestionRepo().insertAsync({
    feature: 'PRD-AI-002',
    entityName: 'Product',
    entityId: Number(productId),
    field: 'Price',
    content: String(Number(middle.toFixed(2))),
    status: SUGGESTION_STATE.Generated,
    createdBy: customer?.email ?? null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    priceSuggested: true,
    suggestion,
    suggestedPrice: Number(middle.toFixed(2)),
    comparables: comparables.length,
    priceRange: { lowest: prices[0], highest: prices[prices.length - 1] },
    priceChanged: false,
    label: generatedLabel(),
    stateModel: 'SM-AI-03',
    rule: 'BR-AI-002',
  };
}

/**
 * AC-AI-002-04-01: the quality check. Values outside the expected range, or inconsistent with
 * another attribute, are listed as flags; saving is not blocked. The value rules belong to the
 * CAT-005 category schema, which AI only reads.
 */
export async function qualityFlagsAsync({ productId, storeId = 1 }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const { schemaInForceAsync } = await import('../../product-cat/services/schema.js');
  const flags = [];
  const rulesRead = [];
  for (const categoryId of (product.categoryIds ?? []).map(Number)) {
    // eslint-disable-next-line no-await-in-loop
    const found = await schemaInForceAsync({ categoryId, storeId });
    const rules = found.schema?.valueRules ?? [];
    rulesRead.push({ categoryId, rules: rules.length, inheritedFrom: found.inheritedFrom ?? null });
    for (const rule of rules) {
      const value = (product.specifications ?? {})[rule.attribute]
        ?? product[rule.attribute] ?? null;
      if (value === null || value === undefined || value === '') continue;
      const numeric = Number(value);
      if (rule.minimum !== undefined && rule.minimum !== null && numeric < Number(rule.minimum)) {
        flags.push({
          attribute: rule.attribute, value, kind: 'below the expected range', expected: `at least ${rule.minimum}`, categoryId,
        });
      }
      if (rule.maximum !== undefined && rule.maximum !== null && numeric > Number(rule.maximum)) {
        flags.push({
          attribute: rule.attribute, value, kind: 'above the expected range', expected: `at most ${rule.maximum}`, categoryId,
        });
      }
      // a rule may also say that one attribute has to agree with another
      if (rule.consistentWith) {
        const other = (product.specifications ?? {})[rule.consistentWith]
          ?? product[rule.consistentWith] ?? null;
        if (other !== null && other !== undefined && other !== ''
          && Number(other) > 0 && numeric > Number(other)) {
          flags.push({
            attribute: rule.attribute,
            value,
            kind: 'inconsistent with another attribute',
            expected: `not more than ${rule.consistentWith} (${other})`,
            categoryId,
          });
        }
      }
    }
  }
  return {
    ok: true,
    productId: Number(productId),
    flags,
    savingBlocked: false,
    valueRulesOwner: 'PRD-CAT-005',
    valueRulesRead: rulesRead,
    valueRulesConfigured: rulesRead.some((r) => r.rules > 0),
  };
}

/**
 * AC-AI-002-05-01 (SM-AI-03): a generated image is shown for review with the AI label and becomes
 * a product picture only when the seller accepts it. The accepted file goes through the ADM-008
 * check like any other upload (decision SINGLE-FILTER).
 */
export async function generateImageAsync({
  productId, prompt = null, customer = null, gateways = null, storeId = 1,
}) {
  const permission = NATIVE_PERMISSION.Product;
  if (!await authorizeAsync(permission, customer)) return denied(permission);
  const provider = await getSettingAsync('aisettings.imagegenerationprovider', storeId, null);
  if (provider === null || provider === undefined) {
    return {
      ok: false,
      notConfigured: true,
      setting: 'aisettings.imagegenerationprovider',
      why: 'no image-generation service is named in any source',
      nothingSaved: true,
    };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const adapter = gateways?.['Ai.ImageGeneration'] ?? null;
  const answer = adapter?.generateImageAsync
    ? await adapter.generateImageAsync({
      prompt: prompt ?? product.shortDescription ?? product.name, storeId,
    }).catch((err) => ({ status: 'error', reason: err.message }))
    : { status: 'error', reason: 'no image-generation provider is configured' };
  if (answer?.status !== 'generated') {
    return {
      ok: false,
      messageKey: 'Ai.GenerationFailed',
      message: resource('Ai.GenerationFailed'),
      nothingSaved: true,
      reason: answer?.reason ?? null,
    };
  }
  const suggestion = await suggestionRepo().insertAsync({
    feature: 'PRD-AI-002',
    entityName: 'Product',
    entityId: Number(productId),
    field: 'Picture',
    content: null,
    fileName: answer.fileName,
    contentType: answer.contentType,
    bytesBase64: answer.bytesBase64,
    status: SUGGESTION_STATE.Generated,
    createdBy: customer?.email ?? null,
    provider,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    suggestion,
    shownForReview: true,
    label: generatedLabel(),
    becomesAPictureOnlyWhenAccepted: true,
    pictureId: null,
    stateModel: 'SM-AI-03',
    rule: 'BR-AI-002',
  };
}

/**
 * SM-AI-03: the person accepts a suggestion. Only now does the record change, and only now is the
 * use logged (AUD-AI-003). A generated picture goes through IC-ADM-08 CheckUpload first.
 */
export async function acceptSuggestionAsync({
  suggestionId, customer = null, storeId = 1,
}) {
  const suggestion = await suggestionRepo().getByIdAsync(Number(suggestionId));
  if (!suggestion) return { ok: false, message: 'no such suggestion' };
  if (suggestion.status !== SUGGESTION_STATE.Generated) {
    return {
      ok: false, refused: true, from: suggestion.status, stateModel: 'SM-AI-03', nothingChanged: true,
    };
  }
  const permission = NATIVE_PERMISSION[suggestion.entityName] ?? DRAFTING_USE;
  if (!await authorizeAsync(permission, customer)) return denied(permission);
  let applied = null;
  let uploadCheck = null;
  if (suggestion.field === 'Picture') {
    uploadCheck = await checkUploadAsync({
      contextCode: GENERATED_IMAGE_CONTEXT,
      fileName: suggestion.fileName,
      contentType: suggestion.contentType ?? null,
      bytes: Buffer.from(String(suggestion.bytesBase64 ?? ''), 'base64'),
      actor: customer?.email ?? 'a seller',
    });
    if (uploadCheck.ok !== true) {
      return {
        ok: false,
        uploadRefused: true,
        messageKey: uploadCheck.messageKey ?? null,
        message: uploadCheck.message ?? null,
        checkedBy: 'PRD-ADM-008',
        uploadContext: GENERATED_IMAGE_CONTEXT,
        nothingChanged: true,
      };
    }
    applied = await repository('Picture').insertAsync({
      entityName: 'Product',
      entityId: suggestion.entityId,
      fileName: suggestion.fileName,
      mimeType: suggestion.contentType ?? 'image/png',
      aiGenerated: true,
      createdOnUtc: now(),
    });
    await repository('ProductPicture').insertAsync({
      productId: suggestion.entityId, pictureId: applied.id, displayOrder: 99,
    });
  } else if (suggestion.entityName && suggestion.field) {
    const entity = await repository(suggestion.entityName).getByIdAsync(Number(suggestion.entityId));
    if (entity) {
      const field = suggestion.field.charAt(0).toLowerCase() + suggestion.field.slice(1);
      applied = await repository(suggestion.entityName).updateAsync({
        ...entity,
        [field]: suggestion.field === 'Price' ? Number(suggestion.content) : suggestion.content,
      });
    }
  }
  const saved = await suggestionRepo().updateAsync({
    ...suggestion,
    status: SUGGESTION_STATE.Accepted,
    acceptedBy: customer?.email ?? null,
    acceptedOnUtc: now(),
  });
  const logged = await logAiUseAsync({
    feature: suggestion.feature,
    user: customer,
    entityName: suggestion.entityName,
    entityId: suggestion.entityId,
    provider: suggestion.provider ?? null,
    model: suggestion.model ?? null,
    storeId,
  });
  return {
    ok: true,
    suggestion: saved,
    status: saved.status,
    applied,
    pictureId: suggestion.field === 'Picture' ? applied?.id ?? null : null,
    uploadCheck,
    uploadCheckedBy: suggestion.field === 'Picture' ? 'PRD-ADM-008' : null,
    aiUseLogEntry: logged.entry,
    auditEvent: 'AUD-AI-003',
    stateModel: 'SM-AI-03',
  };
}

/** SM-AI-03: the person discards a suggestion and nothing changes. */
export async function discardSuggestionAsync({ suggestionId, customer = null }) {
  const suggestion = await suggestionRepo().getByIdAsync(Number(suggestionId));
  if (!suggestion) return { ok: false, message: 'no such suggestion' };
  if (suggestion.status !== SUGGESTION_STATE.Generated) {
    return {
      ok: false, refused: true, from: suggestion.status, stateModel: 'SM-AI-03', nothingChanged: true,
    };
  }
  const saved = await suggestionRepo().updateAsync({
    ...suggestion,
    status: SUGGESTION_STATE.Discarded,
    discardedBy: customer?.email ?? null,
    discardedOnUtc: now(),
  });
  return {
    ok: true, suggestion: saved, status: saved.status, recordChanged: false, stateModel: 'SM-AI-03',
  };
}

/* ======================================================= AI-004 and AI-009 ========== */

/**
 * AC-AI-004-01-01: a draft reply on a ticket, labelled, placed in the reply box; nothing is sent
 * until the agent sends it.
 */
export async function draftReplyAsync({
  ticketId, customer = null, gateways = null, storeId = 1,
}) {
  if (!await authorizeAsync(DRAFTING_USE, customer)) return denied(DRAFTING_USE);
  const ticket = await repository('SupportTicket').getByIdAsync(Number(ticketId));
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const model = gateways?.['Ai.LanguageModel'] ?? null;
  const answer = model?.generateTextAsync
    ? await model.generateTextAsync({
      subject: ticket.subject, keywords: ticket.body ?? ticket.subject, tone: 'helpful', storeId,
    }).catch((err) => ({ status: 'error', reason: err.message }))
    : { status: 'error', reason: 'no language-model provider is configured' };
  if (answer?.status !== 'answered') {
    return {
      ok: false,
      messageKey: 'Ai.GenerationFailed',
      message: resource('Ai.GenerationFailed'),
      nothingSent: true,
      reason: answer?.reason ?? null,
    };
  }
  const suggestion = await suggestionRepo().insertAsync({
    feature: 'PRD-AI-004',
    entityName: 'SupportTicket',
    entityId: Number(ticketId),
    field: 'Reply',
    content: answer.text,
    status: SUGGESTION_STATE.Generated,
    createdBy: customer?.email ?? null,
    provider: answer.provider ?? null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    suggestion,
    draft: answer.text,
    placedInReplyBox: true,
    label: generatedLabel(),
    sent: false,
    stateModel: 'SM-AI-03',
    rule: 'BR-AI-002',
  };
}

/**
 * AC-AI-004-02-01: a summary of a DOC document, labelled and stored linked to the document; the
 * document itself is not changed.
 */
export async function summariseDocumentAsync({
  documentId, customer = null, gateways = null, storeId = 1,
}) {
  if (!await authorizeAsync(DRAFTING_USE, customer)) return denied(DRAFTING_USE);
  const document = await repository('Document').getByIdAsync(Number(documentId));
  if (!document) return { ok: false, message: 'no such document' };
  const model = gateways?.['Ai.LanguageModel'] ?? null;
  const answer = model?.generateTextAsync
    ? await model.generateTextAsync({
      subject: document.title ?? document.fileName, keywords: 'a summary', storeId,
    }).catch((err) => ({ status: 'error', reason: err.message }))
    : { status: 'error', reason: 'no language-model provider is configured' };
  if (answer?.status !== 'answered') {
    return {
      ok: false, messageKey: 'Ai.GenerationFailed', message: resource('Ai.GenerationFailed'), nothingSaved: true,
    };
  }
  const suggestion = await suggestionRepo().insertAsync({
    feature: 'PRD-AI-004',
    entityName: 'Document',
    entityId: Number(documentId),
    field: 'Summary',
    content: answer.text,
    status: SUGGESTION_STATE.Generated,
    createdBy: customer?.email ?? null,
    provider: answer.provider ?? null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const after = await repository('Document').getByIdAsync(Number(documentId));
  return {
    ok: true,
    suggestion,
    summary: answer.text,
    linkedToDocumentId: Number(documentId),
    label: generatedLabel(),
    documentChanged: JSON.stringify(after) !== JSON.stringify(document),
    stateModel: 'SM-AI-03',
    rule: 'BR-AI-002',
  };
}

/**
 * AC-AI-009-01-01: a contract or letter draft from a DOC-001 template. It is issued only after a
 * person edits or approves it and issues it through DOC-001 - AI issues nothing.
 */
export async function draftFromTemplateAsync({
  templateId, details = {}, customer = null, gateways = null, storeId = 1,
}) {
  if (!await authorizeAsync(DRAFTING_USE, customer)) return denied(DRAFTING_USE);
  const template = await repository('DocumentTemplate').getByIdAsync(Number(templateId));
  if (!template) {
    return { ok: false, message: 'no such document template', templateOwner: 'PRD-DOC-001' };
  }
  const model = gateways?.['Ai.LanguageModel'] ?? null;
  const answer = model?.generateTextAsync
    ? await model.generateTextAsync({
      subject: template.name ?? template.code,
      keywords: Object.entries(details).map(([k, v]) => `${k}: ${v}`).join(', '),
      tone: 'formal',
      storeId,
    }).catch((err) => ({ status: 'error', reason: err.message }))
    : { status: 'error', reason: 'no language-model provider is configured' };
  if (answer?.status !== 'answered') {
    return {
      ok: false, messageKey: 'Ai.GenerationFailed', message: resource('Ai.GenerationFailed'), nothingSaved: true,
    };
  }
  const suggestion = await suggestionRepo().insertAsync({
    feature: 'PRD-AI-009',
    entityName: 'DocumentTemplate',
    entityId: Number(templateId),
    field: 'Draft',
    content: answer.text,
    status: SUGGESTION_STATE.Generated,
    createdBy: customer?.email ?? null,
    provider: answer.provider ?? null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    suggestion,
    draft: answer.text,
    fromTemplate: template.name ?? template.code,
    label: generatedLabel(),
    issued: false,
    issuedThrough: 'PRD-DOC-001',
    needsAPersonToEditOrApprove: true,
    stateModel: 'SM-AI-03',
    rule: 'BR-AI-002',
  };
}
