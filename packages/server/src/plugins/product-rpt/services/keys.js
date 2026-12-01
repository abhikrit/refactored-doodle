// BR-RPT-060: every new RPT setting key with its type, layer, secret flag and default, so pack
// validation accepts it (PLT-003, NFR-X-008). A key that holds a credential, key or token - the BI
// and external-consumer credentials and the pseudonymisation hashing key - is flagged secret, so
// the pack loader refuses it in a pack and an export omits it (BR-PLT-013).

import { declareSettingKeys, registerPackValidator } from '../../../core/pack-loader.js';
import { resource } from '../../../core/messages.js';

export const RPT_KEY_CATALOGUE = [
  {
    key: 'analyticssettings.extractschedulecron',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-003',
    what: 'when the extract runs (AC-RPT-003-01-01; "schedule not stated")',
  },
  {
    key: 'analyticssettings.extractretrycount',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-003',
    what: 'how many times a failed extract run is retried (AC-RPT-003-01-03; "default not stated")',
  },
  {
    key: 'analyticssettings.offpeakwindow',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-003',
    what: 'the window extracts run in where the shop has no read replica (AC-RPT-003-01-04; "setting, default not stated")',
  },
  {
    key: 'analyticssettings.readreplicaconfigured',
    type: 'boolean',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-003',
    what: 'whether the hosting gives the shop database a read replica (AC-RPT-003-01-04)',
  },
  {
    key: 'analyticssettings.publicdashboardrefreshcron',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-007',
    what: 'how often the public snapshot is rebuilt (AC-RPT-007-01-01; "default not stated")',
  },
  {
    key: 'analyticssettings.minimumgroupsize',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-007',
    what: 'the smallest number of records a public figure may be built from (AC-RPT-007-01-02; "setting, default not stated")',
  },
  {
    key: 'analyticssettings.operationsrefreshseconds',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-010',
    what: 'how often the operations dashboard refreshes (AC-RPT-010-05-01; "default not stated")',
  },
  {
    key: 'analyticssettings.abandonedcartidleminutes',
    type: 'number',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-011',
    what: 'how long a cart is idle before it counts as abandoned (AC-RPT-011-04-01; "setting, default not stated")',
  },
  {
    key: 'analyticssettings.reworkdefinition',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-009',
    what: 'what counts as rework for an operator (AC-RPT-009-01-03; "definitions not stated")',
  },
  {
    key: 'analyticssettings.disputedefinition',
    type: 'string',
    layer: 'client',
    secret: false,
    default: null,
    notStatedInSource: true,
    feature: 'PRD-RPT-009',
    what: 'what counts as a dispute for an operator (AC-RPT-009-01-03; "definitions not stated")',
  },
  // the three secrets: a pack that states one fails validation (BR-RPT-060, CFG-01)
  {
    key: 'analyticssettings.pseudonymisationkey',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    feature: 'PRD-RPT-003',
    what: 'the keyed-hash key for pseudonymised fields; it stays in the client instance and is never exported (BR-RPT-021)',
  },
  {
    key: 'analyticssettings.biconnectionsecret',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    feature: 'PRD-RPT-008',
    what: 'the credential of a BI connection, stored encrypted per instance (AC-RPT-008-01-03)',
  },
  {
    key: 'analyticssettings.consumerapitoken',
    type: 'string',
    layer: 'instance',
    secret: true,
    default: null,
    feature: 'PRD-RPT-004',
    what: 'the token an external report consumer authenticates with (BR-RPT-030)',
  },
];

const byKey = new Map(RPT_KEY_CATALOGUE.map((k) => [k.key, k]));

export const notStatedInSource = () => RPT_KEY_CATALOGUE
  .filter((k) => k.notStatedInSource === true)
  .map((k) => ({ key: k.key, feature: k.feature, why: k.what }));

export function declareRptKeys() {
  return declareSettingKeys({
    owner: 'Product.RPT',
    prefixes: ['analyticssettings.'],
    keys: RPT_KEY_CATALOGUE.filter((k) => !k.secret).map((k) => k.key),
    secretKeys: RPT_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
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

export function registerRptPackValidation() {
  return registerPackValidator({
    feature: 'PRD-RPT-003',
    rule: 'BR-RPT-060 / CFG-01',
    name: 'the RPT key catalogue, and no BI, consumer or hashing credential in a configuration pack',
    fn: async ({ pack = {} } = {}) => {
      const problems = [];
      for (const [key, value] of Object.entries(pack?.settings ?? {})) {
        const lower = String(key).toLowerCase();
        if (!lower.startsWith('analyticssettings.')) continue;
        const entry = byKey.get(lower);
        if (entry?.secret === true) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${resource('Plt.PackSecretRefused', { 0: key })} (BR-RPT-060)`,
          });
          continue;
        }
        if (!entry) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackKeyUnknown',
            message: `${resource('Plt.PackKeyUnknown')} (${key}: the RPT plugin key catalogue does not hold it)`,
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
  owner: 'Product.RPT',
  rule: 'BR-RPT-060',
  keys: RPT_KEY_CATALOGUE,
  secretKeys: RPT_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  notStatedInSource: notStatedInSource(),
  note: 'the BI and consumer credentials and the pseudonymisation key are secrets, so none is a pack value and a pack that states one fails validation',
});
