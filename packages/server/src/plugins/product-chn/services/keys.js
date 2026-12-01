// BR-CHN-003: every CHN setting key with its type, layer, secret flag and default, so pack
// validation accepts it. Every setting that holds a credential, key or token - the SMS provider
// keys, the push keys, the messaging account credentials and the bundled
// facebookexternalauthsettings.clientsecret - is flagged secret, so the pack loader refuses it in
// a pack and an export omits it (BR-PLT-013, CFG-01).

import { declareSettingKeys, registerPackValidator } from '../../../core/pack-loader.js';
import { resource } from '../../../core/messages.js';

export const CHN_KEY_CATALOGUE = [
  {
    key: 'channelssettings.smsretrycount',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-005',
    what: 'how many times a transient SMS failure is retried before the secondary provider or Failed (AC-CHN-005-01-02; "default not stated")',
  },
  {
    key: 'channelssettings.smscommandkeywords',
    type: 'object',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-005',
    what: 'the inbound command keywords, for example STATUS for an order status (AC-CHN-005-02-01; the PRD proposes STATUS and states no set)',
  },
  {
    key: 'channelssettings.smsoptoutkeywords',
    type: 'array',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-012',
    what: 'the keywords that opt a number out, for example STOP (AC-CHN-012-02-01; "Proposed default STOP")',
  },
  {
    key: 'channelssettings.smsoptinkeywords',
    type: 'array',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-012',
    what: 'the keywords that opt a number back in, for example START (AC-CHN-012-02-02)',
  },
  {
    key: 'channelssettings.smssenderid',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-012',
    what: 'the sender id every SMS of this client carries (AC-CHN-012-01-01; no value is stated)',
  },
  {
    key: 'channelssettings.ussdordercount',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-003',
    what: 'how many recent orders the USSD My orders menu lists (AC-CHN-003-01-02; "count a setting, default not stated")',
  },
  {
    key: 'channelssettings.ussdsessiontimeoutseconds',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-003',
    what: 'how long a USSD session may stay open before it times out (SM-CHN-05 names a time limit and no value)',
  },
  {
    key: 'channelssettings.lightmodepicturesize',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-002',
    what: 'the picture size light mode asks for (AC-CHN-002-02-01; "setting, default not stated")',
  },
  {
    key: 'channelssettings.lightmodeenabled',
    type: 'boolean',
    layer: 'store',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-002',
    what: 'whether light mode is on for this store (AC-CHN-002-02-01)',
  },
  {
    key: 'channelssettings.pwa',
    type: 'object',
    layer: 'store',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-002',
    what: 'the web app manifest of this store: name, short name, start address, display mode, theme colour and icons (AC-CHN-002-01-01; no client values are stated)',
  },
  {
    key: 'channelssettings.chatbotchannels',
    type: 'array',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-006',
    what: 'the channels whose inbound messages go to the AI-003 chatbot first (BR-CHN-014; no set is stated)',
  },
  {
    key: 'channelssettings.telegramordercount',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-008',
    what: 'how many recent orders the Telegram bot reads out (AC-CHN-008-01-01 says "recent orders" and states no number)',
  },
  {
    key: 'channelssettings.inboundrouting',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-CHN-006',
    what: 'where an inbound message goes when the chatbot does not take it: the live chat console, or CRM intake when it is set to tickets (BR-CHN-014, "per the routing setting"; the source names the setting but no key and no value but tickets)',
  },
  // the secrets: a pack that states one fails validation (BR-CHN-003, CFG-01)
  {
    key: 'channelssettings.smsproviderkey',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    feature: 'PRD-CHN-005',
    what: 'the SMS provider credential',
  },
  {
    key: 'channelssettings.pushserverkey',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    feature: 'PRD-CHN-013',
    what: 'the push service key (FCM, APNs or Web Push)',
  },
  {
    key: 'channelssettings.whatsappaccesstoken',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    feature: 'PRD-CHN-006',
    what: 'the WhatsApp Business Platform access token',
  },
  {
    key: 'channelssettings.wechatappsecret',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    feature: 'PRD-CHN-007',
    what: 'the WeChat official-account secret',
  },
  {
    key: 'channelssettings.telegrambottoken',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    feature: 'PRD-CHN-008',
    what: 'the Telegram bot token',
  },
];

/**
 * BR-CHN-003 also names a native key that must never travel in a pack: the Facebook app secret of
 * the bundled external-authentication plugin. The key is nopCommerce's, not CHN's, so CHN does not
 * declare it - it refuses it in a pack.
 */
export const NATIVE_SECRET_KEYS = ['facebookexternalauthsettings.clientsecret'];

const byKey = new Map(CHN_KEY_CATALOGUE.map((k) => [k.key, k]));

export const notStatedInSource = () => CHN_KEY_CATALOGUE
  .filter((k) => k.notStatedInSource === true)
  .map((k) => ({ key: k.key, feature: k.feature, why: k.what }));

export function declareChnKeys() {
  return declareSettingKeys({
    owner: 'Product.CHN',
    prefixes: ['channelssettings.'],
    keys: CHN_KEY_CATALOGUE.filter((k) => !k.secret).map((k) => k.key),
    secretKeys: CHN_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  });
}

const readsAs = (type, value) => {
  switch (type) {
    case 'number': return Number.isFinite(Number(value));
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'string': return typeof value === 'string';
    default: return true;
  }
};

export function registerChnPackValidation() {
  return registerPackValidator({
    feature: 'PRD-CHN-005',
    rule: 'BR-CHN-003 / BR-CHN-013 / CFG-01',
    name: 'the CHN key catalogue, and no channel credential in a configuration pack',
    fn: async ({ pack = {} } = {}) => {
      const problems = [];
      for (const [key, value] of Object.entries(pack?.settings ?? {})) {
        const lower = String(key).toLowerCase();
        // the native Facebook app secret is refused wherever it appears
        if (NATIVE_SECRET_KEYS.includes(lower)) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${resource('Plt.PackSecretRefused', { 0: key })} (BR-CHN-003)`,
          });
          continue;
        }
        if (!lower.startsWith('channelssettings.')) continue;
        const entry = byKey.get(lower);
        if (entry?.secret === true) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${resource('Plt.PackSecretRefused', { 0: key })} (BR-CHN-013)`,
          });
          continue;
        }
        if (!entry) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: the CHN plugin key catalogue does not hold it)`,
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

export const keyCatalogueAsync = async () => ({
  ok: true,
  owner: 'Product.CHN',
  rule: 'BR-CHN-003',
  keys: CHN_KEY_CATALOGUE,
  secretKeys: CHN_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  nativeSecretKeysRefusedInPacks: NATIVE_SECRET_KEYS,
  notStatedInSource: notStatedInSource(),
});
