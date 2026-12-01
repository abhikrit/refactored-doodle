// BR-FIN-012: every new FIN setting key with its type, layer, secret flag and default, so pack
// validation accepts it (PLT-003). Every one is "Not stated" in PRD-FIN section 10.2, so none has
// a hidden default. BR-FIN-010: a key that holds a partner credential is flagged secret, which
// makes the pack loader refuse it and an export omit it (BR-PLT-013).

import { declareSettingKeys, registerPackValidator } from '../../../core/pack-loader.js';
import { resource } from '../../../core/messages.js';

export const FIN_KEY_CATALOGUE = [
  { key: 'financialservicessettings.connectortimeoutseconds', type: 'number', layer: 'client', secret: false },
  { key: 'financialservicessettings.connectorretrycount', type: 'number', layer: 'client', secret: false },
  { key: 'financialservicessettings.financealertrecipients', type: 'array', layer: 'client', secret: false },
  { key: 'financialservicessettings.partnercredential', type: 'string', layer: 'instance', secret: true },
  { key: 'financialservicessettings.insurercredential', type: 'string', layer: 'instance', secret: true },
  { key: 'financialservicessettings.registrycredential', type: 'string', layer: 'instance', secret: true },
];

const byKey = new Map(FIN_KEY_CATALOGUE.map((k) => [k.key, k]));

export function declareFinKeys() {
  return declareSettingKeys({
    owner: 'Product.FIN',
    prefixes: ['financialservicessettings.'],
    keys: FIN_KEY_CATALOGUE.filter((k) => !k.secret).map((k) => k.key),
    secretKeys: FIN_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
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

export function registerFinPackValidation() {
  return registerPackValidator({
    feature: 'PRD-FIN-001',
    rule: 'BR-FIN-010 / BR-FIN-012 / CFG-01',
    name: 'the FIN key catalogue, and no partner credential in a configuration pack',
    fn: async ({ pack = {} } = {}) => {
      const problems = [];
      for (const [key, value] of Object.entries(pack?.settings ?? {})) {
        const lower = String(key).toLowerCase();
        if (!lower.startsWith('financialservicessettings.')) continue;
        const entry = byKey.get(lower);
        if (entry?.secret === true) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${resource('Plt.PackSecretRefused', { 0: key })} (BR-FIN-010)`,
          });
          continue;
        }
        if (!entry) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: the FIN plugin key catalogue does not hold it)`,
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
  owner: 'Product.FIN',
  keys: FIN_KEY_CATALOGUE,
  secretKeys: FIN_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  rule: 'BR-FIN-010 / BR-FIN-012',
  note: 'every key has no default: PRD-FIN section 10.2 states none for either client',
});
