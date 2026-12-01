// PRD-AI-001 AI translation: the native pre-translation of localized fields, the same pre-fill on
// the entity types the AI pack adds, resource pre-translation into a review list, and the approval
// step that holds a translation as a draft until a person accepts it.
//
// BR-AI-002: AI output is a suggestion. A pre-translated field is filled in the form only; nothing
// is written until the editor saves, and where the approval step is on nothing reaches the
// storefront until an approver accepts it.
// BR-PLT-090: PRD-PLT-025 is the only owner of translation status. AI-001 writes the text to the
// native LocalizedProperty and calls IC-PLT-09 SetStatus; it keeps no status of its own.
// IC-AI-05: the translation call itself is the native translation client (Google or DeepL as
// TranslationSettings.TranslationServiceId says).

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { logAiUseAsync } from './governance.js';

const now = () => new Date().toISOString();
const draftRepo = () => repository('AiTranslationDraft');
const propertyRepo = () => repository('LocalizedProperty');
const resourceRepo = () => repository('LocaleStringResource');
const reviewRepo = () => repository('AiResourceReview');

export const TRANSLATION_APPROVE = 'AI.Core.Translation.Approve';

/** SM-AI-02. */
export const DRAFT_STATE = { Pending: 'Pending', Approved: 'Approved', Rejected: 'Rejected' };

export const denied = (permission) => ({
  ok: false, denied: true, permission, nothingChanged: true, nothingSaved: true,
});

/**
 * The entity types pre-translation covers. The first three are the native ones (product, category
 * and the other catalogue entities the native form pre-fills); the rest are what AC-AI-001-02-01
 * names for the AI pack extension.
 */
export const NATIVE_ENTITY_TYPES = [
  'Product', 'Category', 'Manufacturer', 'ProductAttribute', 'SpecificationAttribute',
];
export const PACK_ENTITY_TYPES = [
  'Topic', 'BlogPost', 'NewsItem', 'Menu', 'MessageTemplate', 'Vendor',
];

/** Which fields of an entity type are localized, by key group. */
export const LOCALIZED_FIELDS = {
  Product: ['Name', 'ShortDescription', 'FullDescription'],
  Category: ['Name', 'Description'],
  Manufacturer: ['Name', 'Description'],
  ProductAttribute: ['Name', 'Description'],
  SpecificationAttribute: ['Name'],
  Topic: ['Title', 'Body'],
  BlogPost: ['Title', 'Body'],
  NewsItem: ['Title', 'Full'],
  Menu: ['Title'],
  MessageTemplate: ['Subject', 'Body'],
  Vendor: ['Name', 'Description'],
};

export const translationSettingsAsync = async (storeId = 1) => ({
  allowPreTranslate: await getSettingAsync('translationsettings.allowpretranslate', storeId, false),
  translateFromLanguageId: await getSettingAsync('translationsettings.translatefromlanguageid', storeId, null),
  notTranslateLanguages: await getSettingAsync('translationsettings.nottranslatelanguages', storeId, []),
  translationServiceId: await getSettingAsync('translationsettings.translationserviceid', storeId, null),
  googleKeyEntered: Boolean(await getSettingAsync('translationsettings.googleapikey', storeId, null)),
  deepLKeyEntered: Boolean(await getSettingAsync('translationsettings.deeplauthkey', storeId, null)),
});

/** The configured translation service, as a provider PLT registered by system name. */
function translationService(serviceId) {
  const systemName = serviceId === 'DeepL' || serviceId === 2 ? 'DeepL' : 'Google.Translate';
  const [adapter] = providers(systemName);
  return { systemName, adapter: adapter ?? null };
}

const sourceValueAsync = async ({
  keyGroup, entityId, field, sourceLanguageId,
}) => {
  // the source text is the entity's own field for the source language: the localized row where
  // there is one, else the invariant value on the entity
  const localized = await propertyRepo().getOneAsync((p) => p.localeKeyGroup === keyGroup
    && Number(p.entityId) === Number(entityId) && p.localeKey === field
    && Number(p.languageId) === Number(sourceLanguageId));
  if (localized?.localeValue) return localized.localeValue;
  const entity = await repository(keyGroup).getByIdAsync(Number(entityId));
  if (!entity) return null;
  const direct = entity[field] ?? entity[field.charAt(0).toLowerCase() + field.slice(1)] ?? null;
  return direct ?? null;
};

const currentValueAsync = ({
  keyGroup, entityId, field, languageId,
}) => propertyRepo().getOneAsync((p) => p.localeKeyGroup === keyGroup
  && Number(p.entityId) === Number(entityId) && p.localeKey === field
  && Number(p.languageId) === Number(languageId));

/**
 * AC-AI-001-01-01, 01-02, 01-03 and 02-01: pre-translation. Empty localized fields of every
 * language not in NotTranslateLanguages are filled in the form; a field that already has text is
 * left alone; nothing is saved here at all. An error for one language is logged, the languages
 * already done keep their values and the form is told errors occurred; for DeepL an unsupported
 * language stops the run.
 */
export async function preTranslateAsync({
  entityType, entityId, languageIds = null, storeId = 1,
}) {
  const settings = await translationSettingsAsync(storeId);
  const known = [...NATIVE_ENTITY_TYPES, ...PACK_ENTITY_TYPES];
  if (!known.includes(entityType)) {
    return { ok: false, message: `${entityType} has no pre-translation`, entityTypes: known };
  }
  if (settings.allowPreTranslate !== true) {
    return {
      ok: false,
      notAllowed: true,
      setting: 'translationsettings.allowpretranslate',
      filled: [],
      savedAnything: false,
    };
  }
  if (settings.translateFromLanguageId === null || settings.translateFromLanguageId === undefined) {
    return {
      ok: false,
      notConfigured: true,
      setting: 'translationsettings.translatefromlanguageid',
      filled: [],
      savedAnything: false,
    };
  }
  const { systemName, adapter } = translationService(settings.translationServiceId);
  if (!adapter?.translateAsync) {
    return {
      ok: false,
      serviceNotConfigured: systemName,
      filled: [],
      savedAnything: false,
    };
  }
  const languages = await repository('Language').getAllAsync(() => true);
  const notTranslate = (settings.notTranslateLanguages ?? []).map((l) => Number(l));
  const targets = (languageIds ?? languages.map((l) => l.id))
    .map(Number)
    .filter((id) => id !== Number(settings.translateFromLanguageId))
    .filter((id) => !notTranslate.includes(id));
  const fields = LOCALIZED_FIELDS[entityType] ?? [];
  const filled = [];
  const leftAlone = [];
  const errors = [];
  let stopped = null;

  for (const languageId of targets) {
    if (stopped) break;
    const language = languages.find((l) => Number(l.id) === languageId) ?? null;
    for (const field of fields) {
      // eslint-disable-next-line no-await-in-loop
      const current = await currentValueAsync({
        keyGroup: entityType, entityId, field, languageId,
      });
      if (current?.localeValue) {
        // AC-AI-001-01-02: a field that already has text is not changed
        leftAlone.push({ languageId, field, why: 'that field already has text' });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const source = await sourceValueAsync({
        keyGroup: entityType,
        entityId,
        field,
        sourceLanguageId: settings.translateFromLanguageId,
      });
      if (!source) continue;
      let answer;
      try {
        // eslint-disable-next-line no-await-in-loop
        answer = await adapter.translateAsync({
          text: source,
          sourceLanguageCode: languages.find((l) => Number(l.id) === Number(settings.translateFromLanguageId))?.languageCulture ?? null,
          targetLanguageCode: language?.languageCulture ?? null,
          html: field.toLowerCase().includes('description') || field.toLowerCase().includes('body'),
        });
      } catch (err) {
        answer = { status: 'error', reason: err.message };
      }
      if (answer?.status !== 'translated' || !answer.text) {
        const unsupported = systemName === 'DeepL'
          && /unsupported/i.test(String(answer?.reason ?? ''));
        // eslint-disable-next-line no-await-in-loop
        await repository('Log').insertAsync({
          level: 'Error',
          shortMessage: `The translation service could not translate into language ${languageId}`,
          fullMessage: `${systemName}: ${answer?.reason ?? 'no text came back'} (${entityType} ${entityId}, ${field})`,
          feature: 'PRD-AI-001',
          createdOnUtc: now(),
        });
        errors.push({
          languageId, field, service: systemName, reason: answer?.reason ?? 'no text came back',
        });
        if (unsupported) {
          // AC-AI-001-01-03: for DeepL an unsupported language stops the run
          stopped = { languageId, why: 'DeepL does not support that language', service: 'DeepL' };
          break;
        }
        continue;
      }
      filled.push({
        languageId, field, value: answer.text, machineGenerated: true,
      });
    }
  }
  return {
    ok: errors.length === 0 && stopped === null,
    entityType,
    entityId: Number(entityId),
    // the form's values: the editor sees them and nothing is written yet
    filled,
    leftAlone,
    errors,
    errorsOccurred: errors.length > 0,
    runStopped: stopped,
    savedAnything: false,
    service: systemName,
    contract: 'IC-AI-05',
    rule: 'BR-AI-002',
    entityTypeIsNative: NATIVE_ENTITY_TYPES.includes(entityType),
    entityTypeFromPack: PACK_ENTITY_TYPES.includes(entityType),
  };
}

/**
 * AC-AI-001-02-02: a language pack missing resource strings; the missing ones are pre-filled into
 * a review list and none becomes a locale resource until the editor accepts it.
 */
export async function preTranslateResourcesAsync({
  languageId, storeId = 1,
}) {
  const settings = await translationSettingsAsync(storeId);
  if (settings.translateFromLanguageId === null || settings.translateFromLanguageId === undefined) {
    return {
      ok: false, notConfigured: true, setting: 'translationsettings.translatefromlanguageid',
    };
  }
  const { systemName, adapter } = translationService(settings.translationServiceId);
  if (!adapter?.translateAsync) return { ok: false, serviceNotConfigured: systemName };
  const source = await resourceRepo()
    .getAllAsync((r) => Number(r.languageId) === Number(settings.translateFromLanguageId));
  const target = await resourceRepo()
    .getAllAsync((r) => Number(r.languageId) === Number(languageId));
  const have = new Set(target.map((r) => r.resourceName));
  const missing = source.filter((r) => !have.has(r.resourceName));
  const languages = await repository('Language').getAllAsync(() => true);
  const language = languages.find((l) => Number(l.id) === Number(languageId)) ?? null;
  const reviewed = [];
  for (const row of missing) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await adapter.translateAsync({
      text: row.resourceValue,
      targetLanguageCode: language?.languageCulture ?? null,
      html: false,
    }).catch((err) => ({ status: 'error', reason: err.message }));
    if (answer?.status !== 'translated') continue;
    // eslint-disable-next-line no-await-in-loop
    const existing = await reviewRepo().getOneAsync((r) => r.resourceName === row.resourceName
      && Number(r.languageId) === Number(languageId));
    // eslint-disable-next-line no-await-in-loop
    reviewed.push(existing
      ? await reviewRepo().updateAsync({ ...existing, value: answer.text, updatedOnUtc: now() })
      : await reviewRepo().insertAsync({
        resourceName: row.resourceName,
        languageId: Number(languageId),
        value: answer.text,
        accepted: false,
        createdOnUtc: now(),
        storeId: Number(storeId),
      }));
  }
  const saved = await resourceRepo()
    .getAllAsync((r) => Number(r.languageId) === Number(languageId));
  return {
    ok: true,
    missingCount: missing.length,
    reviewList: reviewed.map((r) => ({
      id: r.id, resourceName: r.resourceName, value: r.value, accepted: r.accepted === true,
    })),
    savedAsLocaleResources: saved.length - target.length,
    nothingSavedUntilAccepted: true,
    service: systemName,
    rule: 'BR-AI-002',
  };
}

export const resourceReviewAsync = ({ languageId = null } = {}) => reviewRepo()
  .getAllAsync((r) => (languageId === null || Number(r.languageId) === Number(languageId)));

/** AC-AI-001-02-02: the editor accepts a reviewed resource and it becomes a locale resource. */
export async function acceptResourceAsync({ reviewId, customer = null, storeId = 1 }) {
  const row = await reviewRepo().getByIdAsync(Number(reviewId));
  if (!row) return { ok: false, message: 'no such reviewed resource' };
  const existing = await resourceRepo().getOneAsync((r) => r.resourceName === row.resourceName
    && Number(r.languageId) === Number(row.languageId));
  const resource = existing
    ? await resourceRepo().updateAsync({ ...existing, resourceValue: row.value })
    : await resourceRepo().insertAsync({
      resourceName: row.resourceName,
      resourceValue: row.value,
      languageId: Number(row.languageId),
    });
  await reviewRepo().updateAsync({ ...row, accepted: true, acceptedOnUtc: now() });
  await logAiUseAsync({
    feature: 'PRD-AI-001',
    user: customer,
    entityName: 'LocaleStringResource',
    entityId: resource.id,
    provider: 'the configured translation service',
    storeId,
  });
  return { ok: true, resource, accepted: true };
}

/* ======================================================= the approval step =========== */

export const approvalEntityTypesAsync = async (storeId = 1) => await getSettingAsync('aisettings.translationapprovalentitytypes', storeId, null) ?? [];

export const draftsAsync = ({ status = null, entityType = null } = {}) => draftRepo()
  .getAllAsync((d) => (status === null || d.status === status)
    && (entityType === null || d.entityName === entityType));

/**
 * AC-AI-001-03-01 and 03-02 (SM-AI-02): the editor saves an AI-filled translation. With the
 * approval step on for that entity type it becomes a Pending draft and the storefront keeps the
 * text it has; with the step off it goes straight to the native LocalizedProperty and its PLT-025
 * status is Unchecked. AI keeps no translation status of its own either way.
 */
export async function saveTranslationAsync({
  entityType, entityId, languageId, field, value, customer = null, storeId = 1,
}) {
  const approvalFor = await approvalEntityTypesAsync(storeId);
  const needsApproval = approvalFor.includes(entityType);
  const beforeRow = await currentValueAsync({
    keyGroup: entityType, entityId, field, languageId,
  });
  if (needsApproval) {
    const draft = await draftRepo().insertAsync({
      entityName: entityType,
      entityId: Number(entityId),
      languageId: Number(languageId),
      propertyName: field,
      value,
      status: DRAFT_STATE.Pending,
      createdBy: customer?.email ?? null,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    return {
      ok: true,
      held: true,
      draft,
      status: DRAFT_STATE.Pending,
      storefrontValue: beforeRow?.localeValue ?? null,
      storefrontUnchanged: true,
      writtenToLocalizedProperty: false,
      stateModel: 'SM-AI-02',
      approvalRequiredFor: approvalFor,
    };
  }
  const saved = await writeLocalizedPropertyAsync({
    entityType, entityId, languageId, field, value,
  });
  const status = await setPltStatusAsync({
    entityType, entityId, languageId, status: 'Unchecked', user: customer?.email ?? null,
  });
  return {
    ok: true,
    held: false,
    property: saved,
    writtenToLocalizedProperty: true,
    translationStatus: status.status ?? null,
    translationStatusOwner: 'PRD-PLT-025',
    aiKeepsNoTranslationStatus: true,
    contract: 'IC-PLT-09',
    rule: 'BR-PLT-090',
  };
}

async function writeLocalizedPropertyAsync({
  entityType, entityId, languageId, field, value,
}) {
  const existing = await currentValueAsync({
    keyGroup: entityType, entityId, field, languageId,
  });
  if (existing) return propertyRepo().updateAsync({ ...existing, localeValue: value });
  return propertyRepo().insertAsync({
    localeKeyGroup: entityType,
    entityId: Number(entityId),
    localeKey: field,
    languageId: Number(languageId),
    localeValue: value,
  });
}

/** IC-PLT-09 SetStatus: PRD-PLT-025 is the only writer of translation status (BR-PLT-090). */
async function setPltStatusAsync({
  entityType, entityId, languageId, status, user = null,
}) {
  const [plt] = providers('IC-PLT-09');
  if (!plt?.setStatusAsync) {
    return { ok: false, message: 'PRD-PLT-025 is not installed, so no translation status is kept' };
  }
  return plt.setStatusAsync({
    entityName: entityType,
    entityId: Number(entityId),
    keyGroup: entityType,
    languageId: Number(languageId),
    status,
    user,
  }).catch((err) => ({ ok: false, message: err.message }));
}

/**
 * AC-AI-001-03-01 (SM-AI-02): a user holding AI.Core.Translation.Approve approves a draft. The
 * text is written to the native LocalizedProperty, IC-PLT-09 SetStatus makes the PLT-025 status
 * Checked, and the approval is audited (AUD-AI-002).
 */
export async function approveDraftAsync({
  draftId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(TRANSLATION_APPROVE, customer)) return denied(TRANSLATION_APPROVE);
  const draft = await draftRepo().getByIdAsync(Number(draftId));
  if (!draft) return { ok: false, message: 'no such draft' };
  if (draft.status !== DRAFT_STATE.Pending) {
    return {
      ok: false, refused: true, from: draft.status, stateModel: 'SM-AI-02', nothingChanged: true,
    };
  }
  const property = await writeLocalizedPropertyAsync({
    entityType: draft.entityName,
    entityId: draft.entityId,
    languageId: draft.languageId,
    field: draft.propertyName,
    value: draft.value,
  });
  const status = await setPltStatusAsync({
    entityType: draft.entityName,
    entityId: draft.entityId,
    languageId: draft.languageId,
    status: 'Checked',
    user: customer?.email ?? null,
  });
  const saved = await draftRepo().updateAsync({
    ...draft,
    status: DRAFT_STATE.Approved,
    approvedBy: customer?.email ?? null,
    approvedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-AI-002',
    area: 'AI',
    feature: 'PRD-AI-001',
    entity: 'AiTranslationDraft',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: DRAFT_STATE.Pending },
    after: { status: DRAFT_STATE.Approved, approvedBy: saved.approvedBy },
  });
  await logAiUseAsync({
    feature: 'PRD-AI-001',
    user: customer,
    entityName: draft.entityName,
    entityId: draft.entityId,
    provider: 'the configured translation service',
    storeId,
  });
  return {
    ok: true,
    draft: saved,
    status: saved.status,
    property,
    writtenToLocalizedProperty: true,
    translationStatus: status.status?.status ?? 'Checked',
    translationStatusOwner: 'PRD-PLT-025',
    contract: 'IC-PLT-09',
    auditEvent: 'AUD-AI-002',
    stateModel: 'SM-AI-02',
    rule: 'BR-PLT-090',
  };
}

/** AC-AI-001-03-01 (SM-AI-02): a draft rejected with a reason; audited the same way. */
export async function rejectDraftAsync({
  draftId, reason, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(TRANSLATION_APPROVE, customer)) return denied(TRANSLATION_APPROVE);
  const draft = await draftRepo().getByIdAsync(Number(draftId));
  if (!draft) return { ok: false, message: 'no such draft' };
  if (draft.status !== DRAFT_STATE.Pending) {
    return {
      ok: false, refused: true, from: draft.status, stateModel: 'SM-AI-02', nothingChanged: true,
    };
  }
  if (!reason) {
    return { ok: false, message: 'a rejection carries a reason', nothingChanged: true };
  }
  const saved = await draftRepo().updateAsync({
    ...draft,
    status: DRAFT_STATE.Rejected,
    rejectedBy: customer?.email ?? null,
    rejectedReason: reason,
    rejectedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-AI-002',
    area: 'AI',
    feature: 'PRD-AI-001',
    entity: 'AiTranslationDraft',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: DRAFT_STATE.Pending },
    after: { status: DRAFT_STATE.Rejected, reason },
  });
  return {
    ok: true,
    draft: saved,
    status: saved.status,
    writtenToLocalizedProperty: false,
    auditEvent: 'AUD-AI-002',
    stateModel: 'SM-AI-02',
  };
}
