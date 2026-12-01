// The PRD-AI key catalogue (BR-AI-006): every AI setting key with its type, layer, secret flag and
// default, so pack validation accepts it. Every key, token or credential - the native AI and
// translation keys of BR-PLT-013 and the keys of the OCR, ID-check, ML and image services - is
// flagged secret, so a pack that carries one is refused and an export leaves it out (CFG-01).
//
// AI section 10.2 states no value for either client on any AI pack setting, so every one of them
// has default null and is flagged notStatedInSource: nothing falls back to a hidden value.

import { declareSettingKeys, registerPackValidator } from '../../../core/pack-loader.js';
import { resource } from '../../../core/messages.js';

export const AI_KEY_CATALOGUE = [
  {
    key: 'aisettings.translationapprovalentitytypes',
    type: 'array',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-001',
    what: 'the entity types whose AI-filled translations wait for approval (AC-AI-001-03-01; no set is stated)',
  },
  {
    key: 'aisettings.comparablesminimum',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-002',
    what: 'how many comparable products a price suggestion needs (AC-AI-002-03-01, "default not stated")',
  },
  {
    key: 'aisettings.chatbotchannels',
    type: 'array',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-003',
    what: 'the channels the assistant answers on (AC-AI-003-04-01; values not stated, MG-11)',
  },
  {
    key: 'aisettings.chatbotsources',
    type: 'array',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-003',
    what: 'what the assistant may answer from: approved answers and published topics (BR-AI-001)',
  },
  {
    key: 'aisettings.chatbotlanguages',
    type: 'array',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-003',
    what: 'the languages the assistant answers in (AC-AI-003-04-01; not stated)',
  },
  {
    key: 'aisettings.languagemodelanswers',
    type: 'boolean',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-003',
    what: 'whether the assistant may put an answer in its own words, from approved content only (AC-AI-003-01-03)',
  },
  {
    key: 'aisettings.handofffailurecount',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-003',
    what: 'how many failures in a row trigger hand-off (AC-AI-003-03-01, "default not stated")',
  },
  {
    key: 'aisettings.inactivityminutes',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-003',
    what: 'how long a conversation waits before it closes (SM-AI-01, "setting, default not stated")',
  },
  {
    key: 'aisettings.ocrconfidencethreshold',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-005',
    what: 'the confidence below which a read field waits for a person (AC-AI-005-01-01, "default not stated")',
  },
  {
    key: 'aisettings.mlservicetimeoutseconds',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-006',
    what: 'the IC-AI-03 timeout (AC-AI-006-01-02, "setting, default not stated")',
  },
  {
    key: 'aisettings.imagegenerationprovider',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-AI-002',
    what: 'which image-generation service is configured (AC-AI-002-05-01; not named in any source)',
  },
  // the secrets: a pack that states one fails validation (BR-AI-006, CFG-01)
  {
    key: 'aisettings.mlservicekey',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    notStatedInSource: false,
    feature: 'PRD-AI-006',
    what: 'the key of the machine-learning service; it stays on the instance',
  },
  {
    key: 'aisettings.documentservicekey',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    notStatedInSource: false,
    feature: 'PRD-AI-005',
    what: 'the key of the OCR and ID-check service; it stays on the instance',
  },
  {
    key: 'aisettings.imagegenerationkey',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    notStatedInSource: false,
    feature: 'PRD-AI-002',
    what: 'the key of the image-generation service; it stays on the instance',
  },
];

/**
 * BR-AI-006 also names the native AI and translation key settings of BR-PLT-013. They are native
 * keys, not AI pack keys, so they are not in the catalogue above; they are refused in a pack all
 * the same, because a pack must never carry a credential.
 */
export const NATIVE_SECRET_KEYS = [
  'artificialintelligencesettings.geminiapikey',
  'artificialintelligencesettings.chatgptapikey',
  'artificialintelligencesettings.deepseekapikey',
  'translationsettings.googleapikey',
  'translationsettings.deeplauthkey',
];

export const notStatedInSource = () => AI_KEY_CATALOGUE
  .filter((k) => k.notStatedInSource)
  .map((k) => ({ key: k.key, feature: k.feature, why: k.what }));

export function declareAiKeys() {
  return declareSettingKeys({
    owner: 'Product.AI',
    prefixes: ['aisettings.'],
    keys: AI_KEY_CATALOGUE.filter((k) => !k.secret).map((k) => k.key),
    secretKeys: AI_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  });
}

const byKey = new Map(AI_KEY_CATALOGUE.map((k) => [k.key, k]));

const readsAs = (type, value) => {
  switch (type) {
    case 'number': return Number.isFinite(Number(value));
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
    default: return typeof value === 'string';
  }
};

export function registerAiPackValidation() {
  return registerPackValidator({
    feature: 'PRD-AI-010',
    rule: 'BR-AI-006 / CFG-01',
    name: 'the AI key catalogue, and no AI or translation credential in a configuration pack',
    fn: async ({ pack = {} } = {}) => {
      const problems = [];
      for (const [key, value] of Object.entries(pack?.settings ?? {})) {
        const lower = String(key).toLowerCase();
        // the native AI and translation keys of BR-PLT-013 are refused wherever they appear
        if (NATIVE_SECRET_KEYS.includes(lower)) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${resource('Plt.PackSecretRefused', { 0: key })} (BR-AI-006)`,
          });
          continue;
        }
        if (!lower.startsWith('aisettings.')) continue;
        const entry = byKey.get(lower);
        if (entry?.secret === true) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${resource('Plt.PackSecretRefused', { 0: key })} (BR-AI-006)`,
          });
          continue;
        }
        if (!entry) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: the AI plugin key catalogue does not hold it)`,
          });
          continue;
        }
        if (!readsAs(entry.type, value)) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: the value cannot be read as ${entry.type})`,
          });
        }
      }
      return problems;
    },
  });
}

export async function keyCatalogueAsync() {
  return {
    ok: true,
    keys: AI_KEY_CATALOGUE.map((k) => ({
      key: k.key,
      type: k.type,
      layer: k.layer,
      secret: k.secret,
      default: k.default,
      feature: k.feature,
      what: k.what,
      notStatedInSource: k.notStatedInSource === true,
    })),
    nativeSecretKeysRefusedInPacks: NATIVE_SECRET_KEYS,
    notStatedInSource: notStatedInSource(),
    rule: 'BR-AI-006',
  };
}
