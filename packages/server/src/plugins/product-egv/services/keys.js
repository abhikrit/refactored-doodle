// BR-EGV-015: every new EGV setting key with its type, layer, secret flag and default, so pack
// validation accepts it (PLT-003). Every one of them is "Not stated" in PRD-EGV section 10.2, so
// none has a hidden default. BR-EGV-013: a key that holds a credential is flagged secret, which
// makes the pack loader refuse it and an export omit it (BR-PLT-013).

import { declareSettingKeys, registerPackValidator } from '../../../core/pack-loader.js';
import { resource } from '../../../core/messages.js';

export const EGV_KEY_CATALOGUE = [
  { key: 'egovsettings.appointmentreminderleadhours', type: 'number', layer: 'client', secret: false },
  { key: 'egovsettings.connectortimeoutseconds', type: 'number', layer: 'client', secret: false },
  { key: 'egovsettings.connectorretrycount', type: 'number', layer: 'client', secret: false },
  { key: 'egovsettings.priorityservices', type: 'array', layer: 'client', secret: false },
  { key: 'egovsettings.agencyconnectorkey', type: 'string', layer: 'instance', secret: true },
  { key: 'egovsettings.identityconnectortoken', type: 'string', layer: 'instance', secret: true },
];

const byKey = new Map(EGV_KEY_CATALOGUE.map((k) => [k.key, k]));

export function declareEgvKeys() {
  return declareSettingKeys({
    owner: 'Product.EGV',
    prefixes: ['egovsettings.'],
    keys: EGV_KEY_CATALOGUE.filter((k) => !k.secret).map((k) => k.key),
    secretKeys: EGV_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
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

export function registerEgvPackValidation() {
  return registerPackValidator({
    feature: 'PRD-EGV-001',
    rule: 'BR-EGV-013 / BR-EGV-015 / CFG-01',
    name: 'the EGV key catalogue, and no agency or identity credential in a configuration pack',
    fn: async ({ pack = {} } = {}) => {
      const problems = [];
      for (const [key, value] of Object.entries(pack?.settings ?? {})) {
        const lower = String(key).toLowerCase();
        if (!lower.startsWith('egovsettings.')) continue;
        const entry = byKey.get(lower);
        if (entry?.secret === true) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${resource('Plt.PackSecretRefused', { 0: key })} (BR-EGV-013)`,
          });
          continue;
        }
        if (!entry) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: the EGV plugin key catalogue does not hold it)`,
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
  owner: 'Product.EGV',
  keys: EGV_KEY_CATALOGUE,
  secretKeys: EGV_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  rule: 'BR-EGV-013 / BR-EGV-015',
  note: 'every key has no default: PRD-EGV section 10.2 states none for either client',
});
