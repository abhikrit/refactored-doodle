// The PLT plugin setting-key catalogue (PRD-PLT section 10.2) and the pack rule that enforces it.
//
// Every key below is "Not stated in source" for both clients in section 10.2, so every one is a
// pack value with no hidden default: with the key unset the function that reads it reports that
// the value is not configured instead of inventing one. The two secrets (BR-PLT-013) can never be
// a pack value, and the instance-bound keys (BR-PLT-014) never travel in a pack.

import { declareSettingKeys, registerPackValidator } from '../../../core/pack-loader.js';
import { resource } from '../../../core/messages.js';

export const PLT_KEY_CATALOGUE = [
  { key: 'plt.instance.archiveperioddays', type: 'number', layer: 'global', secret: false },
  { key: 'plt.installation.disabledplugins', type: 'array', layer: 'installation', secret: false },
  { key: 'plt.health.token', type: 'string', layer: 'installation', secret: true },
  { key: 'plt.health.allowedips', type: 'array', layer: 'installation', secret: false },
  { key: 'plt.monitoring.alertrecipients', type: 'array', layer: 'client', secret: false },
  { key: 'plt.rateprovider.tolerance', type: 'number', layer: 'client', secret: false },
  { key: 'plt.idempotency.keyretentionhours', type: 'number', layer: 'global', secret: false },
  { key: 'plt.distributedcache.enabled', type: 'boolean', layer: 'installation', secret: false },
  { key: 'plt.distributedcache.type', type: 'string', layer: 'installation', secret: false },
  { key: 'plt.distributedcache.instancename', type: 'string', layer: 'installation', secret: false, instanceBound: true },
  { key: 'plt.dataprovider', type: 'string', layer: 'installation', secret: false },
  { key: 'plt.controlleditems', type: 'array', layer: 'global', secret: false },
  { key: 'plt.instancerole', type: 'string', layer: 'installation', secret: false, instanceBound: true },
  { key: 'plt.instancecode', type: 'string', layer: 'installation', secret: false, instanceBound: true },
];

/** The two key families whose names carry a component or a metric. */
export const PLT_KEY_PREFIXES = [
  { prefix: 'plt.hosting.', type: 'number', note: 'the resource need of one hosted component (PLT-026)' },
  { prefix: 'plt.monitoring.threshold.', type: 'number', note: 'the threshold of one monitored metric (PLT-014)' },
];

const byKey = new Map(PLT_KEY_CATALOGUE.map((k) => [k.key, k]));

export const pltKeyAllowed = (key) => byKey.has(key)
  || PLT_KEY_PREFIXES.some((p) => key.startsWith(p.prefix));

export const pltKeyType = (key) => byKey.get(key)?.type
  ?? PLT_KEY_PREFIXES.find((p) => key.startsWith(p.prefix))?.type
  ?? null;

export function declarePltKeys() {
  return declareSettingKeys({
    owner: 'Product.PLT',
    prefixes: ['plt.'],
    keys: PLT_KEY_CATALOGUE.filter((k) => !k.secret).map((k) => k.key),
    secretKeys: PLT_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  });
}

const readsAs = (type, value) => {
  if (value === null || value === undefined) return false;
  switch (type) {
    case 'number': return Number.isFinite(Number(value));
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    default: return true;
  }
};

/**
 * AC-PLT-003-01-04 and 01-07 applied to this module's own keys: a plt.* key the catalogue does not
 * hold is refused, a value that cannot be read as its type is refused, and a secret key in a pack
 * is refused (BR-PLT-013). The instance-bound keys are not refused here - a pack exported from one
 * instance carries them - but they never travel in a promotion or a clone, which is where
 * BR-PLT-014 applies (promotion.js INSTANCE_BOUND_KEYS).
 */
export function registerPltPackValidation() {
  return registerPackValidator({
    feature: 'PRD-PLT-003',
    rule: 'BR-PLT-013 / BR-PLT-014 / CFG-01',
    name: 'the PLT key catalogue, and no platform secret in a configuration pack',
    fn: async ({ pack = {} } = {}) => {
      const problems = [];
      for (const [key, value] of Object.entries(pack?.settings ?? {})) {
        const lower = String(key).toLowerCase();
        if (!lower.startsWith('plt.')) continue;
        const entry = byKey.get(lower);
        if (entry?.secret === true) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${resource('Plt.PackSecretRefused', { 0: key })} (BR-PLT-013)`,
          });
          continue;
        }
        if (!pltKeyAllowed(lower)) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: the PLT plugin key catalogue does not hold it)`,
          });
          continue;
        }
        const type = pltKeyType(lower);
        if (type && !readsAs(type, value)) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: the value cannot be read as ${type})`,
          });
        }
      }
      return problems;
    },
  });
}

export const keyCatalogueAsync = async () => ({
  ok: true,
  owner: 'Product.PLT',
  keys: PLT_KEY_CATALOGUE,
  prefixes: PLT_KEY_PREFIXES,
  secretKeys: PLT_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  instanceBoundKeys: PLT_KEY_CATALOGUE.filter((k) => k.instanceBound).map((k) => k.key),
  rule: 'BR-PLT-013 / BR-PLT-014',
  note: 'every key has no default: the pack states the value, because section 10.2 states none',
});
