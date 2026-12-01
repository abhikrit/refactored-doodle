import { declareSettingKeys, registerPackValidator } from '../../../core/pack-loader.js';
import { resource } from '../../../core/messages.js';

// BR-SVC-101: every new SVC setting key with its type, layer, secret flag and default, so pack
// validation accepts it (PLT-003, NFR-X-008). SVC holds no credential, key or token setting, so
// every row below is secret: false. Per-service values are rows of SVC entities (ServicePolicy,
// ServicePricing, RentalCapacity), never setting keys.
//
// A value the PRD states as "Not stated in source" has no default here: the key exists with
// default null and is listed in notStatedInSource, so nothing is hidden behind a guess.

export const SVC_SETTING_KEYS = [
  {
    key: 'servicessettings.rentalholdminutes',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-SVC-008',
    what: 'how long a rental hold is counted against other customers (AC-SVC-008-02-02; "hold time is a setting, default not stated")',
  },
  {
    key: 'servicessettings.signoffwindowhours',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-SVC-005',
    what: 'how long the shopper has to confirm a completed service before it is accepted automatically (AC-SVC-005-02-02; "window is a setting, default not stated")',
  },
  {
    key: 'servicessettings.noshowgraceminutes',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-SVC-003',
    what: 'the grace period after the start before a customer no-show may be recorded (AC-SVC-003-04-01; the PRD names a grace period and no value)',
  },
  {
    key: 'servicessettings.balanceoverdueaction',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    allowed: ['remind', 'cancel'],
    feature: 'PRD-SVC-004',
    what: 'what happens when a balance stays unpaid past its due point (AC-SVC-004-03-03; "action is a setting, default not stated")',
  },
  {
    key: 'servicessettings.serviceprovidersellertype',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-SVC-002',
    what: 'the name of the SEL-010 seller type that is the service-provider category (AC-SVC-002-05-01 / FC-M11-014 name the category and no value); with no value no vendor is in it, so nothing is assumed',
  },
  {
    key: 'servicessettings.vouchercodelength',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-SVC-009',
    what: 'the length of the voucher code before its check character (BR-SVC-070 states unique, not guessable and a check character, no length)',
  },
];

const byKey = new Map(SVC_SETTING_KEYS.map((k) => [k.key, k]));

export function declareSvcKeys() {
  return declareSettingKeys({
    owner: 'Product.SVC',
    prefixes: ['servicessettings.'],
    keys: SVC_SETTING_KEYS.filter((k) => !k.secret).map((k) => k.key),
    secretKeys: SVC_SETTING_KEYS.filter((k) => k.secret).map((k) => k.key),
  });
}

const readsAs = (type, value) => {
  switch (type) {
    case 'number': return Number.isFinite(Number(value));
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    default: return true;
  }
};

/**
 * BR-SVC-101: a pack may carry only a key this catalogue holds, read as the type it declares. SVC
 * holds no credential setting, so there is no secret to refuse here - the check stays in place so
 * that a future SVC key cannot be added as one without being declared.
 */
export function registerSvcPackValidation() {
  return registerPackValidator({
    feature: 'PRD-SVC-001',
    rule: 'BR-SVC-101 / CFG-01',
    name: 'the SVC key catalogue',
    fn: async ({ pack = {} } = {}) => {
      const problems = [];
      for (const [key, value] of Object.entries(pack?.settings ?? {})) {
        const lower = String(key).toLowerCase();
        if (!lower.startsWith('servicessettings.')) continue;
        const entry = byKey.get(lower);
        if (entry?.secret === true) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${resource('Plt.PackSecretRefused', { 0: key })} (BR-SVC-101)`,
          });
          continue;
        }
        if (!entry) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: the SVC plugin key catalogue does not hold it)`,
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
          continue;
        }
        if (Array.isArray(entry.allowed) && !entry.allowed.includes(value)) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: ${JSON.stringify(value)} is not one of ${entry.allowed.join(', ')})`,
          });
        }
      }
      // the host iterates this, so it is an array of problems, never a wrapper object
      return problems;
    },
  });
}

export const notStatedInSource = () => SVC_SETTING_KEYS
  .filter((k) => k.notStatedInSource === true)
  .map((k) => ({ key: k.key, feature: k.feature, why: k.what }));

export async function keyCatalogueAsync() {
  return {
    ok: true,
    owner: 'Product.SVC',
    rule: 'BR-SVC-101',
    keys: SVC_SETTING_KEYS,
    secretKeys: SVC_SETTING_KEYS.filter((k) => k.secret === true).map((k) => k.key),
    holdsNoCredential: SVC_SETTING_KEYS.every((k) => k.secret === false),
    notStatedInSource: notStatedInSource(),
    perServiceValuesAreRows: ['ServicePolicy', 'ServicePricing', 'RentalCapacity'],
  };
}
