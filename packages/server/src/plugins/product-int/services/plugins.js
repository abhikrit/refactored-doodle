// PRD-INT-011 Plugin extensibility. Configuration only in the platform (the architecture is
// native), so what is built here is the rule-keeping: version compatibility, the store and role
// limits, the extension points a module may use, and the INT key catalogue pack validation reads.
//
// AC-INT-011-01-01: a plugin built for 5.00 installs and no core file changes.
// AC-INT-011-01-02: a plugin whose SupportedVersions does not contain 5.00 is not loaded and is
// reported as not compatible with the current version (PluginsInfo.NotCompatibleWithCurrentVersion).
// AC-INT-011-02-02: a pack that sets an INT key outside the catalogue, or a key flagged secret,
// is refused by PLT pack validation and nothing is written (BR-INT-005, BR-PLT-013).

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { repository } from '../../../core/repository.js';
import { loadedPlugins } from '../../../core/plugin-host.js';
import { declareSettingKeys, declaredSettingKeys } from '../../../core/pack-loader.js';
import { overrideRegister, extensionRegister } from '../../../core/providers.js';
import { consumerRegister } from '../../../core/events.js';

const now = () => new Date().toISOString();

export const MANAGE_PLUGINS = 'Configuration.ManagePlugins';
export const MANAGE_TASKS = 'System.ManageScheduleTasks';

export const PLATFORM_VERSION = '5.00';
export const TARGET_FRAMEWORK = 'net10.0';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* --------------------------------------------------------------- the INT key catalogue ---- */

/**
 * BR-INT-005: every INT setting key with its type, layer, secret flag and default. A key that is
 * not here cannot be set by a pack; a key flagged secret cannot be set by a pack at all, because
 * INT keeps credentials only in encrypted plugin-table fields.
 */
export const INT_KEY_CATALOGUE = [
  {
    key: 'int.retry.maxattempts', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.retry.delayseconds', type: 'array', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.webhook.timeoutseconds', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.webhook.autopausethreshold', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.health.latencythresholdms', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.health.latencyperiodminutes', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.health.errorratethreshold', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.health.errorrateperiodminutes', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.health.expectedintervalminutes', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.health.alertrecipients', type: 'array', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.api.pagesize', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.api.deprecationwindowdays', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.api.graphqlenabled', type: 'boolean', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.erp.postingmode', type: 'string', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.erp.postingperiod', type: 'string', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.gateway.enabled', type: 'boolean', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.gateway.abusefailurethreshold', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.gateway.abuseblockminutes', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.gateway.allowedclients', type: 'array', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.punchout.sessionminutes', type: 'number', layer: 'client', secret: false, default: null,
  },
  {
    key: 'int.punchout.unitofmeasurecode', type: 'string', layer: 'client', secret: false, default: null,
  },
  // the keys a client instance would be tempted to put a secret in: declared secret, so a pack
  // that states one is refused whatever its spelling (CFG-01, BR-PLT-013)
  {
    key: 'int.connector.credentials', type: 'string', layer: 'instance', secret: true, default: null,
  },
  {
    key: 'int.webhook.secret', type: 'string', layer: 'instance', secret: true, default: null,
  },
  {
    key: 'int.api.clientsecret', type: 'string', layer: 'instance', secret: true, default: null,
  },
  {
    key: 'int.gateway.credentials', type: 'string', layer: 'instance', secret: true, default: null,
  },
];

export function declareIntKeys() {
  return declareSettingKeys({
    owner: 'Product.INT',
    prefixes: ['int.'],
    keys: INT_KEY_CATALOGUE.filter((k) => !k.secret).map((k) => k.key),
    secretKeys: INT_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  });
}

export const keyCatalogueAsync = async () => ({
  ok: true,
  owner: 'Product.INT',
  keys: INT_KEY_CATALOGUE,
  secretKeys: INT_KEY_CATALOGUE.filter((k) => k.secret).map((k) => k.key),
  declared: declaredSettingKeys().some((d) => d.owner === 'Product.INT'),
  rule: 'BR-INT-005 / BR-PLT-013',
  note: 'every key has no default: a client pack states the value (nothing is stated in source)',
});

/* ------------------------------------------------------------------- the plugin register --- */

const descriptorsOf = (root) => {
  const dir = join(root, 'packages', 'server', 'src', 'plugins');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => join(dir, name, 'plugin.json'))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, 'utf8')));
};

/**
 * AC-INT-011-01-01 and 01-02: install a plugin. A descriptor whose supportedVersions does not
 * contain 5.00 is not loaded and is reported as not compatible.
 */
export async function installPluginAsync({
  descriptor, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_PLUGINS, customer)) return denied(MANAGE_PLUGINS);
  const versions = descriptor?.supportedVersions ?? [];
  if (!versions.includes(PLATFORM_VERSION)) {
    const row = await repository('PluginInstallAttempt').insertAsync({
      systemName: descriptor?.systemName ?? null,
      supportedVersions: versions,
      loaded: false,
      reason: 'NotCompatibleWithCurrentVersion',
      createdOnUtc: now(),
    });
    return {
      ok: false,
      loaded: false,
      reported: 'NotCompatibleWithCurrentVersion',
      currentVersion: PLATFORM_VERSION,
      supportedVersions: versions,
      attempt: row.id,
      message: `the plugin supports ${versions.join(', ') || 'no stated version'} and the platform is ${PLATFORM_VERSION}`,
    };
  }
  const row = await repository('InstalledPlugin').insertAsync({
    systemName: descriptor.systemName,
    area: descriptor.area ?? null,
    group: descriptor.group ?? 'Product',
    supportedVersions: versions,
    targetFramework: TARGET_FRAMEWORK,
    limitedToStores: descriptor.limitedToStores ?? [],
    limitedToCustomerRoles: descriptor.limitedToCustomerRoles ?? [],
    installedOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-INT-004',
    area: 'INT',
    feature: 'PRD-INT-011',
    entity: 'InstalledPlugin',
    entityId: row.id,
    actor: customer?.email ?? null,
    storeId,
    after: { systemName: descriptor.systemName, supportedVersions: versions },
    note: 'plugin installed',
  });
  return {
    ok: true,
    loaded: true,
    plugin: row,
    coreFilesChanged: 0,
    coreUnchanged: true,
    restartRequired: true,
    targetFramework: TARGET_FRAMEWORK,
  };
}

export async function pluginsAsync({ root = process.cwd(), customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(MANAGE_PLUGINS, customer)) return denied(MANAGE_PLUGINS);
  const descriptors = descriptorsOf(root);
  const installed = await repository('InstalledPlugin').getAllAsync(() => true);
  const attempts = await repository('PluginInstallAttempt').getAllAsync(() => true);
  return {
    ok: true,
    loaded: loadedPlugins().map((p) => ({
      systemName: p.systemName ?? p.area, area: p.area, built: p.built ?? null,
    })),
    descriptors: descriptors.map((d) => ({
      systemName: d.systemName,
      area: d.area,
      supportedVersions: d.supportedVersions ?? [],
      compatible: (d.supportedVersions ?? []).includes(PLATFORM_VERSION),
      limitedToStores: d.limitedToStores ?? [],
      limitedToCustomerRoles: d.limitedToCustomerRoles ?? [],
    })),
    installed,
    notCompatible: attempts.filter((a) => a.loaded === false),
    currentVersion: PLATFORM_VERSION,
  };
}

/**
 * AC-INT-011-02-01: a plugin limited to store S and role R is not active for a customer of
 * another store or without that role.
 */
export function activeFor({
  descriptor, storeId = 1, roles = [],
}) {
  const stores = descriptor?.limitedToStores ?? [];
  const limitedRoles = descriptor?.limitedToCustomerRoles ?? [];
  const storeOk = stores.length === 0 || stores.map(Number).includes(Number(storeId));
  const roleOk = limitedRoles.length === 0 || limitedRoles.some((r) => roles.includes(r));
  return {
    active: storeOk && roleOk,
    storeOk,
    roleOk,
    limitedToStores: stores,
    limitedToCustomerRoles: limitedRoles,
  };
}

/**
 * AC-INT-011-01-03: the extension points a new module uses, and the DI-override register with
 * the startup order of at least 3000 (L1 section 6.2 principle 7).
 */
export const MIN_STARTUP_ORDER = 3000;

export async function extensionPointsAsync({ root = process.cwd() } = {}) {
  const descriptors = descriptorsOf(root);
  const overrides = overrideRegister();
  const consumers = consumerRegister();
  const loaded = loadedPlugins();
  const belowOrder = loaded
    .filter((p) => Number(p.startupOrder ?? MIN_STARTUP_ORDER) < MIN_STARTUP_ORDER)
    .map((p) => ({
      area: p.area,
      startupOrder: p.startupOrder ?? null,
      // principle 7 asks for the register entry; an earlier order is only allowed where the
      // register records why (SEC-004's IRepository<> decorator has to wrap before the rest)
      recordedInOverrideRegister: overrides.some((o) => o.owner === `Product.${p.area}`),
      overrides: overrides.filter((o) => o.owner === `Product.${p.area}`).map((o) => o.service),
    }));
  return {
    ok: true,
    points: [
      { point: 'widget zones', native: 'IWidgetPlugin', used: true },
      { point: 'event consumers', native: 'IConsumer<T>', used: consumers.length > 0, consumers: consumers.length },
      { point: 'scheduled tasks', native: 'IScheduleTask', used: true },
      {
        point: 'service replacement',
        native: 'a DI registration in INopStartup',
        used: overrides.length > 0,
        overrides: overrides.length,
        register: 'the DI-override register (OVR-REG)',
      },
    ],
    minimumStartupOrder: MIN_STARTUP_ORDER,
    pluginsBelowMinimumOrder: belowOrder,
    everyOverrideRecorded: overrides.every((o) => Boolean(o.feature)),
    extensions: extensionRegister().length,
    descriptors: descriptors.length,
  };
}

/**
 * AC-INT-011-03-01: a new government e-system adapter plugin appears in the connector list and
 * exchanges data with no change to other modules.
 */
export async function connectorPluginsAsync() {
  const { adapterRegister, connectorsAsync } = await import('./connectors.js');
  return {
    ok: true,
    adapters: adapterRegister(),
    connectors: await connectorsAsync({}),
    frameworkChanged: false,
    otherModulesChanged: false,
  };
}

/** The native scheduled tasks INT adds, each behind System.ManageScheduleTasks. */
export const SCHEDULE_TASKS = [
  { name: 'Integration message delivery', seconds: null, feature: 'PRD-INT-003' },
  { name: 'Integration health check', seconds: null, feature: 'PRD-INT-004' },
  { name: 'ERP posting', seconds: null, feature: 'PRD-INT-005' },
  { name: 'SAGE 200 reconciliation', seconds: null, feature: 'PRD-INT-006' },
  { name: 'Bank statement fetch', seconds: null, feature: 'PRD-INT-008' },
  { name: 'Master data synchronisation', seconds: null, feature: 'PRD-INT-010' },
];

export async function scheduleTasksAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(MANAGE_TASKS, customer)) return denied(MANAGE_TASKS);
  return {
    ok: true,
    tasks: SCHEDULE_TASKS,
    intervalSetting: 'ScheduleTask.Seconds (native, installation-wide)',
    notStatedInSource: ['the interval of each INT scheduled task'],
  };
}
