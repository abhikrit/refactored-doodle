// PRD-PLT-025 Translation management.
//
// Spec: docs/prd/modules/PRD-PLT.md section 7.25, SM-PLT-06, BR-PLT-090, BR-PLT-013, IC-PLT-09,
// AUD-PLT-011.
//
// PLT-025 is the only owner of translation status (BR-PLT-090): AI-001 sets Checked through
// IC-PLT-09 and keeps no status of its own. The text itself stays in the native
// LocaleStringResource and LocalizedProperty rows; only the status is a PLT table.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { setResourceAsync, languagesAsync } from './localisation.js';

const now = () => new Date().toISOString();
const statusRepo = () => repository('TranslationStatus');
const resourceRepo = () => repository('LocaleStringResource');
const propertyRepo = () => repository('LocalizedProperty');

export const MANAGE_LANGUAGES = 'Configuration.ManageLanguages';
export const TRANSLATION_CONTRACT = 'IC-PLT-09';

/** SM-PLT-06. */
export const TRANSLATION_STATUS = {
  untranslated: 'Untranslated',
  unchecked: 'Unchecked',
  checked: 'Checked',
};

/** BR-PLT-013: the machine-translation keys that are secrets and never leave an instance. */
export const SECRET_KEYS = ['translationsettings.googleapikey', 'translationsettings.deeplauthkey'];

/** The native TranslationServiceId options. */
export const TRANSLATION_SERVICES = ['Google.Translate', 'DeepL'];

/** The localized entity fields the new export covers, by key group. */
export const LOCALIZED_FIELDS = {
  Product: ['Name', 'ShortDescription', 'FullDescription'],
  Category: ['Name', 'Description'],
  Topic: ['Title', 'Body'],
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** IC-PLT-09 is registered so AI-001 can set a status without owning one. */
export function registerTranslationContract() {
  return registerProvider(TRANSLATION_CONTRACT, {
    owner: 'Product.PLT',
    feature: 'PRD-PLT-025',
    operations: ['SetStatus'],
    setStatusAsync: async (request) => setStatusAsync(request),
  });
}

export function registerTranslationServices(mocks = {}) {
  for (const systemName of TRANSLATION_SERVICES) {
    const adapter = mocks?.[systemName] ?? null;
    if (adapter) {
      registerProvider(systemName, {
        owner: 'Product.PLT', feature: 'PRD-PLT-025', external: true, ...adapter,
      });
    }
  }
  return TRANSLATION_SERVICES.filter((s) => providers(s).length > 0);
}

const statusKey = (row) => `${row.entityName}:${row.entityId ?? 0}:${row.keyGroup ?? ''}:${row.languageId}`;

async function statusRowAsync({
  entityName, entityId = null, keyGroup = null, languageId,
}) {
  return statusRepo().getOneAsync((r) => r.entityName === entityName
    && String(r.entityId ?? '') === String(entityId ?? '')
    && String(r.keyGroup ?? '') === String(keyGroup ?? '')
    && Number(r.languageId) === Number(languageId));
}

/**
 * SM-PLT-06, BR-PLT-090. The only writer of TranslationStatus. Called by this module and, through
 * IC-PLT-09, by AI-001 on draft approval.
 */
export async function setStatusAsync({
  entityName, entityId = null, keyGroup = null, languageId, status, user = null, sourceText = null,
}) {
  if (!Object.values(TRANSLATION_STATUS).includes(status)) {
    return { ok: false, message: `the status is one of ${Object.values(TRANSLATION_STATUS).join(', ')}` };
  }
  const language = await repository('Language').getByIdAsync(languageId);
  if (!language) return { ok: false, message: `no language ${languageId}`, contract: TRANSLATION_CONTRACT };
  const existing = await statusRowAsync({
    entityName, entityId, keyGroup, languageId,
  });
  const from = existing?.status ?? TRANSLATION_STATUS.untranslated;
  const allowed = {
    [TRANSLATION_STATUS.untranslated]: [TRANSLATION_STATUS.unchecked, TRANSLATION_STATUS.checked],
    [TRANSLATION_STATUS.unchecked]: [TRANSLATION_STATUS.checked, TRANSLATION_STATUS.unchecked],
    [TRANSLATION_STATUS.checked]: [TRANSLATION_STATUS.unchecked],
  };
  if (!(allowed[from] ?? []).includes(status)) {
    return {
      ok: false,
      rejected: true,
      from,
      to: status,
      stateModel: 'SM-PLT-06',
      message: `SM-PLT-06: ${from} to ${status} is not an allowed transition.`,
    };
  }
  const row = {
    entityName,
    entityId,
    keyGroup,
    languageId: Number(languageId),
    status,
    sourceText: sourceText ?? existing?.sourceText ?? null,
    checkedBy: status === TRANSLATION_STATUS.checked ? (user ?? null) : null,
    checkedOnUtc: status === TRANSLATION_STATUS.checked ? now() : null,
  };
  const saved = existing
    ? await statusRepo().updateAsync({ ...existing, ...row })
    : await statusRepo().insertAsync({ ...row, createdOnUtc: now() });
  if (status === TRANSLATION_STATUS.checked) {
    await auditAsync({
      event: 'AUD-PLT-011',
      area: 'PLT',
      feature: 'PRD-PLT-025',
      entity: 'TranslationStatus',
      entityId: saved.id,
      actor: user ?? null,
      before: { status: from },
      after: { status, checkedBy: row.checkedBy, checkedOnUtc: row.checkedOnUtc },
      note: 'translation marked checked',
    });
  }
  return {
    ok: true, status: saved, owner: 'PRD-PLT-025', contract: TRANSLATION_CONTRACT, stateModel: 'SM-PLT-06',
  };
}

export const statusesAsync = (filter = {}) => statusRepo().getAllAsync(
  (r) => (filter.languageId ? Number(r.languageId) === Number(filter.languageId) : true)
    && (filter.status ? r.status === filter.status : true),
);

export const statusOfAsync = statusRowAsync;

/**
 * AC-PLT-025-01-01: one file per language holding every locale resource (native ExportXml) and
 * every localized entity field (new export), each with its source text and current translation.
 */
export async function exportForTranslationAsync({
  languageId, customer = null, defaultLanguageId = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_LANGUAGES, customer)) return denied(MANAGE_LANGUAGES);
  const language = await repository('Language').getByIdAsync(languageId);
  if (!language) return { ok: false, message: `no language ${languageId}` };
  const sourceLanguageId = Number(defaultLanguageId
    ?? await getSettingAsync('localizationsettings.defaultlanguageid', storeId, 1));
  const all = await resourceRepo().getAllAsync();
  const source = all.filter((r) => Number(r.languageId) === sourceLanguageId);
  const mine = new Map(all.filter((r) => Number(r.languageId) === Number(languageId))
    .map((r) => [r.resourceName, r.resourceValue]));
  const resources = source.map((r) => ({
    name: r.resourceName,
    sourceText: r.resourceValue,
    translation: mine.get(r.resourceName) ?? null,
  }));

  const properties = await propertyRepo().getAllAsync();
  const sourceProps = properties.filter((p) => Number(p.languageId) === sourceLanguageId);
  const localizedFields = [];
  for (const [keyGroup, fields] of Object.entries(LOCALIZED_FIELDS)) {
    const entities = await repository(keyGroup).getAllAsync();
    for (const entity of entities) {
      for (const field of fields) {
        const sourceValue = sourceProps.find(
          (p) => p.localeKeyGroup === keyGroup && Number(p.entityId) === entity.id && p.localeKey === field,
        )?.localeValue ?? entity[field.charAt(0).toLowerCase() + field.slice(1)] ?? null;
        if (sourceValue === null || sourceValue === undefined) continue;
        const translation = properties.find(
          (p) => p.localeKeyGroup === keyGroup && Number(p.entityId) === entity.id
            && p.localeKey === field && Number(p.languageId) === Number(languageId),
        )?.localeValue ?? null;
        const status = await statusRowAsync({
          entityName: keyGroup, entityId: entity.id, keyGroup: field, languageId,
        });
        localizedFields.push({
          keyGroup,
          entityId: entity.id,
          field,
          sourceText: sourceValue,
          translation,
          status: status?.status ?? TRANSLATION_STATUS.untranslated,
        });
      }
    }
  }
  return {
    ok: true,
    file: {
      name: `translation-${language.languageCulture ?? language.culture ?? language.id}.xml`,
      contentType: 'text/xml',
    },
    languageId: Number(languageId),
    language: language.name,
    sourceLanguageId,
    resources,
    localizedFields,
    exportedThrough: { resources: 'native LanguageController.ExportXml', entityFields: 'the new PLT-025 export' },
    counts: { resources: resources.length, localizedFields: localizedFields.length },
  };
}

/**
 * AC-PLT-025-01-02, BR-PLT-090: the import updates resources and localized fields and marks them
 * Unchecked.
 */
export async function importTranslationAsync({
  languageId, resources = [], localizedFields = [], customer = null,
}) {
  if (!await authorizeAsync(MANAGE_LANGUAGES, customer)) return denied(MANAGE_LANGUAGES);
  const language = await repository('Language').getByIdAsync(languageId);
  if (!language) return { ok: false, message: `no language ${languageId}` };
  const updated = { resources: 0, localizedFields: 0 };
  const statuses = [];
  for (const entry of resources) {
    if (entry.translation === null || entry.translation === undefined || entry.translation === '') continue;
    await setResourceAsync({ languageId, name: entry.name, value: entry.translation, actor: customer });
    const status = await setStatusAsync({
      entityName: 'LocaleStringResource',
      entityId: null,
      keyGroup: entry.name,
      languageId,
      status: TRANSLATION_STATUS.unchecked,
      sourceText: entry.sourceText ?? null,
    });
    statuses.push(status.status);
    updated.resources += 1;
  }
  for (const entry of localizedFields) {
    if (entry.translation === null || entry.translation === undefined || entry.translation === '') continue;
    await saveLocalizedPropertyAsync({
      keyGroup: entry.keyGroup, entityId: entry.entityId, field: entry.field, languageId, value: entry.translation,
    });
    const status = await setStatusAsync({
      entityName: entry.keyGroup,
      entityId: entry.entityId,
      keyGroup: entry.field,
      languageId,
      status: TRANSLATION_STATUS.unchecked,
      sourceText: entry.sourceText ?? null,
    });
    statuses.push(status.status);
    updated.localizedFields += 1;
  }
  return {
    ok: true,
    languageId: Number(languageId),
    updated,
    allUnchecked: statuses.every((s) => s?.status === TRANSLATION_STATUS.unchecked),
    importedThrough: { resources: 'native LanguageController.ImportXml', entityFields: 'the new PLT-025 import' },
    rule: 'BR-PLT-090',
  };
}

async function saveLocalizedPropertyAsync({
  keyGroup, entityId, field, languageId, value,
}) {
  const existing = await propertyRepo().getOneAsync(
    (p) => p.localeKeyGroup === keyGroup && Number(p.entityId) === Number(entityId)
      && p.localeKey === field && Number(p.languageId) === Number(languageId),
  );
  if (existing) return propertyRepo().updateAsync({ ...existing, localeValue: value });
  return propertyRepo().insertAsync({
    localeKeyGroup: keyGroup,
    entityId: Number(entityId),
    localeKey: field,
    languageId: Number(languageId),
    localeValue: value,
  });
}

/**
 * AC-PLT-025-01-03: per language, the share of resources and content fields translated and
 * checked.
 */
export async function coverageReportAsync({ customer = null, storeId = 1 } = {}) {
  if (!await authorizeAsync(MANAGE_LANGUAGES, customer)) return denied(MANAGE_LANGUAGES);
  const languages = await languagesAsync();
  const sourceLanguageId = Number(await getSettingAsync('localizationsettings.defaultlanguageid', storeId, 1));
  const all = await resourceRepo().getAllAsync();
  const names = [...new Set(all.filter((r) => Number(r.languageId) === sourceLanguageId).map((r) => r.resourceName))];
  const statuses = await statusRepo().getAllAsync();
  const properties = await propertyRepo().getAllAsync();
  const sourceFieldKeys = [];
  for (const [keyGroup, fields] of Object.entries(LOCALIZED_FIELDS)) {
    const entities = await repository(keyGroup).getAllAsync();
    for (const entity of entities) {
      for (const field of fields) {
        const camel = field.charAt(0).toLowerCase() + field.slice(1);
        if (entity[camel] === undefined || entity[camel] === null) continue;
        sourceFieldKeys.push({ keyGroup, entityId: entity.id, field });
      }
    }
  }
  const rows = languages.map((language) => {
    const translatedResources = new Set(all
      .filter((r) => Number(r.languageId) === language.id)
      .map((r) => r.resourceName));
    const checkedResources = statuses.filter(
      (s) => s.entityName === 'LocaleStringResource' && Number(s.languageId) === language.id
        && s.status === TRANSLATION_STATUS.checked,
    ).length;
    const translatedFields = sourceFieldKeys.filter((k) => properties.some(
      (p) => p.localeKeyGroup === k.keyGroup && Number(p.entityId) === k.entityId
        && p.localeKey === k.field && Number(p.languageId) === language.id,
    )).length;
    const checkedFields = statuses.filter(
      (s) => s.entityName !== 'LocaleStringResource' && Number(s.languageId) === language.id
        && s.status === TRANSLATION_STATUS.checked,
    ).length;
    const share = (part, total) => (total === 0 ? null : Number(((part / total) * 100).toFixed(1)));
    return {
      languageId: language.id,
      language: language.name,
      culture: language.languageCulture ?? language.culture ?? null,
      resources: {
        total: names.length,
        translated: [...translatedResources].filter((n) => names.includes(n)).length,
        checked: checkedResources,
        translatedShare: share([...translatedResources].filter((n) => names.includes(n)).length, names.length),
        checkedShare: share(checkedResources, names.length),
      },
      contentFields: {
        total: sourceFieldKeys.length,
        translated: translatedFields,
        checked: checkedFields,
        translatedShare: share(translatedFields, sourceFieldKeys.length),
        checkedShare: share(checkedFields, sourceFieldKeys.length),
      },
    };
  });
  return { ok: true, rows, basis: 'REQ-KTDA-LOC-001' };
}

/** AC-PLT-025-02-01: a reviewer marks a translation Checked, with reviewer and date. */
export async function markCheckedAsync({
  entityName, entityId = null, keyGroup = null, languageId, customer = null,
}) {
  if (!await authorizeAsync(MANAGE_LANGUAGES, customer)) return denied(MANAGE_LANGUAGES);
  return setStatusAsync({
    entityName, entityId, keyGroup, languageId, status: TRANSLATION_STATUS.checked, user: customer?.email ?? null,
  });
}

/**
 * AC-PLT-025-02-02: when the source text of a Checked translation changes, the translation becomes
 * Unchecked.
 */
export async function sourceTextChangedAsync({
  entityName, entityId = null, keyGroup = null, newSourceText, languageId = null,
}) {
  const rows = await statusRepo().getAllAsync((r) => r.entityName === entityName
    && String(r.entityId ?? '') === String(entityId ?? '')
    && String(r.keyGroup ?? '') === String(keyGroup ?? '')
    && (languageId ? Number(r.languageId) === Number(languageId) : true));
  const reset = [];
  for (const row of rows) {
    if (row.sourceText === newSourceText) continue;
    const next = await statusRepo().updateAsync({
      ...row,
      status: TRANSLATION_STATUS.unchecked,
      sourceText: newSourceText,
      checkedBy: null,
      checkedOnUtc: null,
      resetBySourceChange: true,
    });
    reset.push({ languageId: next.languageId, status: next.status });
  }
  return {
    ok: true, reset, rule: 'BR-PLT-090', stateModel: 'SM-PLT-06',
  };
}

/**
 * AC-PLT-025-02-03: AI-001 writes the text to LocalizedProperty and calls IC-PLT-09 SetStatus.
 * With the AI approval step on and an approver holding the AI approval permission the status
 * becomes Checked with the approver and date; with the step off the text is saved as Unchecked.
 */
export async function aiDraftWrittenAsync({
  keyGroup, entityId, field, languageId, text, approvalStepOn = false, approver = null,
  aiApprovalPermission = 'Ai.Core.Drafts.Approve',
}) {
  await saveLocalizedPropertyAsync({
    keyGroup, entityId, field, languageId, value: text,
  });
  if (approvalStepOn !== true) {
    const unchecked = await setStatusAsync({
      entityName: keyGroup, entityId, keyGroup: field, languageId, status: TRANSLATION_STATUS.unchecked,
    });
    return {
      ok: true,
      status: unchecked.status?.status ?? null,
      approvalStep: 'off',
      writtenBy: 'PRD-AI-001',
      statusOwner: 'PRD-PLT-025',
      contract: TRANSLATION_CONTRACT,
    };
  }
  if (!await authorizeAsync(aiApprovalPermission, approver)) {
    return {
      ok: false,
      denied: true,
      permission: aiApprovalPermission,
      message: 'The AI draft approval needs the AI approval permission.',
    };
  }
  const checked = await setStatusAsync({
    entityName: keyGroup,
    entityId,
    keyGroup: field,
    languageId,
    status: TRANSLATION_STATUS.checked,
    user: approver?.email ?? null,
  });
  return {
    ok: true,
    status: checked.status?.status ?? null,
    checkedBy: checked.status?.checkedBy ?? null,
    checkedOnUtc: checked.status?.checkedOnUtc ?? null,
    approvalStep: 'on',
    writtenBy: 'PRD-AI-001',
    statusOwner: 'PRD-PLT-025',
    contract: TRANSLATION_CONTRACT,
    rule: 'BR-PLT-090',
  };
}

/**
 * AC-PLT-025-01-04: machine pre-translation. The generated texts are marked Unchecked and the API
 * keys are secrets never exported in a pack (BR-PLT-013).
 */
export async function preTranslateAsync({
  keyGroup, entityId, fields = null, languageId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_LANGUAGES, customer)) return denied(MANAGE_LANGUAGES);
  const allowed = await getSettingAsync('translationsettings.allowpretranslate', storeId, false);
  if (allowed !== true) {
    return {
      ok: false, refused: true, message: 'TranslationSettings.AllowPreTranslate is off.', setting: 'translationsettings.allowpretranslate',
    };
  }
  const serviceId = await getSettingAsync('translationsettings.translationserviceid', storeId, null);
  if (!TRANSLATION_SERVICES.includes(serviceId)) {
    return {
      ok: false,
      message: `TranslationSettings.TranslationServiceId names one of ${TRANSLATION_SERVICES.join(' or ')}`,
      configured: serviceId,
    };
  }
  const service = providers(serviceId)[0] ?? null;
  if (!service) return { ok: false, message: `${serviceId} is not installed` };
  const language = await repository('Language').getByIdAsync(languageId);
  if (!language) return { ok: false, message: `no language ${languageId}` };
  const entity = await repository(keyGroup).getByIdAsync(entityId);
  if (!entity) return { ok: false, message: `no ${keyGroup} ${entityId}` };

  const wanted = fields ?? LOCALIZED_FIELDS[keyGroup] ?? [];
  const generated = [];
  for (const field of wanted) {
    const camel = field.charAt(0).toLowerCase() + field.slice(1);
    const sourceText = entity[camel] ?? null;
    if (!sourceText) continue;
    const answer = await service.translateAsync({
      text: sourceText,
      targetLanguageCode: language.languageCulture ?? language.culture ?? null,
    });
    await saveLocalizedPropertyAsync({
      keyGroup, entityId, field, languageId, value: answer.text,
    });
    const status = await setStatusAsync({
      entityName: keyGroup,
      entityId,
      keyGroup: field,
      languageId,
      status: TRANSLATION_STATUS.unchecked,
      sourceText,
    });
    generated.push({ field, text: answer.text, status: status.status?.status ?? null });
  }
  return {
    ok: true,
    service: serviceId,
    languageId: Number(languageId),
    generated,
    allUnchecked: generated.every((g) => g.status === TRANSLATION_STATUS.unchecked),
    secretKeys: SECRET_KEYS,
    secretsNeverExported: 'BR-PLT-013',
  };
}
