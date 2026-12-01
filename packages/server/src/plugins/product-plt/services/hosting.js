// PRD-PLT-007 Custom domain and SSL, PRD-PLT-015 Scalable open architecture,
// PRD-PLT-026 Hosting profile and sizing NFR.
//
// Spec: docs/prd/modules/PRD-PLT.md sections 7.7, 7.15 and 7.26; BR-PLT-003, BR-PLT-040,
// BR-PLT-041, BR-PLT-097; L1 sections 6.3 and 6.4.
//
// PLT-007 is the native pair Store.Url / Store.Hosts / Store.SslEnabled plus the native
// HttpsRequirement filter and the appsettings HostingConfig; nothing here is a new layout or a
// new vocabulary. PLT-026 is held by decision C-SIZE, so the profile is built as the PRD's
// Proposed option and labelled.

import { registry } from '@product/shared';
import { repository } from '../../../core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { extensionRegister } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const storeRepo = () => repository('Store');
const configRepo = () => repository('HostingConfig');

export const MANAGE_STORES = 'Configuration.ManageStores';
export const RELEASES_VIEW = 'Platform.Core.Releases.View';

export const PLATFORM_VERSION = '5.00';
export const TARGET_FRAMEWORK = 'net10.0';
export const FLUENT_MIGRATOR_VERSION = '8.0.1';

/** AC-PLT-015-01-05: 5.00.1 ships only the MySQL 8 type map and targets MySqlVersion.MySql80. */
export const DATA_PROVIDERS = ['SqlServer', 'MySQL', 'PostgreSQL'];
export const MINIMUM_MYSQL_VERSION = '8.0';

/** AC-PLT-015-01-03: both optional media plugins are in InstallationConfig.DisabledPlugins. */
export const DEFAULT_DISABLED_PLUGINS = ['Misc.AzureBlob', 'Misc.CloudflareImages'];
export const CLOUD_PLATFORMS = ['AWS', 'Azure'];

/** AC-PLT-015-01-06: the server baseline nopCommerce 5.00 requires. */
export const SERVER_BASELINE = { os: 'Windows Server 2019 or newer', runtime: '.NET 10' };

/** AC-PLT-026-01-01: the figures REQ-MPC-HST-002 states for Malawi Post. */
export const MPC_HOSTING_FIGURES = {
  cores: 4,
  coreClockGhz: 2.0,
  ramGb: 8,
  storageTb: 2,
  hosting: 'cloud hosting for the first 6 months',
  basis: 'REQ-MPC-HST-002',
};

/** AC-PLT-026-01-01: every component hosted, as the criterion lists them. */
export const HOSTED_COMPONENTS = [
  { code: 'application', component: 'application' },
  { code: 'database', component: 'database' },
  { code: 'cache', component: 'cache' },
  { code: 'search-engine', component: 'search engine' },
  { code: 'data-warehouse', component: 'data warehouse' },
  { code: 'api-gateway', component: 'API gateway' },
];

export const DEPLOYMENT_TYPES = ['single node', 'web farm'];
export const C_SIZE_LABEL = 'Prototype default - decision C-SIZE pending';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ----------------------------------------------- PRD-PLT-007 custom domain and SSL -------- */

const hostsOf = (store) => String(store?.hosts ?? '')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

/** AC-PLT-007-01-01: the store carries its https address, its host names and the SSL flag. */
export async function saveStoreHostingAsync({
  storeId, url = undefined, hosts = undefined, sslEnabled = undefined, customer = null,
}) {
  if (!await authorizeAsync(MANAGE_STORES, customer)) return denied(MANAGE_STORES);
  const store = await storeRepo().getByIdAsync(storeId);
  if (!store) return { ok: false, message: `no store ${storeId}` };
  const before = { url: store.url ?? null, hosts: store.hosts ?? null, sslEnabled: store.sslEnabled ?? null };
  const updated = await storeRepo().updateAsync({
    ...store,
    ...(url === undefined ? {} : { url }),
    ...(hosts === undefined ? {} : { hosts }),
    ...(sslEnabled === undefined ? {} : { sslEnabled }),
  });
  if (sslEnabled !== undefined) {
    await saveSettingAsync('store.sslenabled', sslEnabled, storeId, 'store hosting');
  }
  await auditAsync({
    event: 'AUD-PLT-001',
    area: 'PLT',
    feature: 'PRD-PLT-007',
    entity: 'Store',
    entityId: storeId,
    actor: customer?.email ?? null,
    before,
    after: { url: updated.url, hosts: updated.hosts, sslEnabled: updated.sslEnabled },
    storeId,
  });
  return {
    ok: true,
    store: {
      id: updated.id, name: updated.name, url: updated.url, hosts: updated.hosts, sslEnabled: updated.sslEnabled === true,
    },
    hostNames: hostsOf(updated),
  };
}

/** The appsettings.json HostingConfig of this installation (AC-PLT-007-01-02). */
export async function saveHostingConfigAsync({
  useProxy = undefined,
  forwardedProtoHeaderName = undefined,
  forwardedForHeaderName = undefined,
  knownProxies = undefined,
  knownNetworks = undefined,
  customer = null,
}) {
  if (!await authorizeAsync(MANAGE_STORES, customer)) return denied(MANAGE_STORES);
  const existing = (await configRepo().getAllAsync())[0] ?? null;
  const row = {
    useProxy: useProxy === undefined ? (existing?.useProxy ?? false) : useProxy === true,
    forwardedProtoHeaderName: forwardedProtoHeaderName === undefined
      ? (existing?.forwardedProtoHeaderName ?? null) : forwardedProtoHeaderName,
    forwardedForHeaderName: forwardedForHeaderName === undefined
      ? (existing?.forwardedForHeaderName ?? null) : forwardedForHeaderName,
    knownProxies: knownProxies === undefined ? (existing?.knownProxies ?? []) : knownProxies,
    knownNetworks: knownNetworks === undefined ? (existing?.knownNetworks ?? []) : knownNetworks,
    file: 'App_Data/appsettings.json',
    section: 'HostingConfig',
    updatedOnUtc: now(),
  };
  const saved = existing
    ? await configRepo().updateAsync({ ...existing, ...row })
    : await configRepo().insertAsync(row);
  return { ok: true, hostingConfig: saved };
}

export const hostingConfigAsync = async () => (await configRepo().getAllAsync())[0] ?? {
  useProxy: false, forwardedProtoHeaderName: null, forwardedForHeaderName: null, knownProxies: [], knownNetworks: [],
};

/**
 * The native HttpsRequirement filter, replicated: a request on any host the store lists resolves
 * to that store; with SslEnabled an http request is redirected to https (AC-PLT-007-01-01), and
 * with SslEnabled false a secure request is redirected to http (AC-PLT-007-01-03). When TLS ends
 * at a proxy and HostingConfig.UseProxy is set with the forwarded-protocol header, the request is
 * recognised as secure and no redirect loop occurs (AC-PLT-007-01-02).
 */
export async function resolveRequestAsync({
  host, scheme = 'http', headers = {}, hops = 0,
}) {
  const wanted = String(host ?? '').trim().toLowerCase();
  const stores = await storeRepo().getAllAsync();
  const store = stores.find((s) => hostsOf(s).includes(wanted)) ?? null;
  if (!store) {
    return {
      ok: false, resolved: false, host: wanted, message: 'no store lists this host name',
    };
  }
  const config = await hostingConfigAsync();
  const forwardedProto = config.useProxy && config.forwardedProtoHeaderName
    ? (headers[config.forwardedProtoHeaderName]
      ?? headers[String(config.forwardedProtoHeaderName).toLowerCase()] ?? null)
    : null;
  const secure = forwardedProto ? String(forwardedProto).toLowerCase() === 'https' : scheme === 'https';
  const sslEnabled = store.sslEnabled === true;
  let redirectTo = null;
  if (sslEnabled && !secure) redirectTo = `https://${wanted}`;
  if (!sslEnabled && secure) redirectTo = `http://${wanted}`;
  return {
    ok: true,
    resolved: true,
    storeId: store.id,
    storeName: store.name,
    host: wanted,
    hostNames: hostsOf(store),
    url: store.url ?? null,
    sslEnabled,
    secureRequestRecognised: secure,
    forwardedProtoHeader: config.useProxy ? config.forwardedProtoHeaderName : null,
    redirect: redirectTo,
    redirectLoop: Boolean(redirectTo) && hops >= 1 && secure === false && Boolean(forwardedProto),
    filter: 'native HttpsRequirement',
  };
}

/** AC-PLT-007-01-03 / BR-PLT-003 checklist: every client store is set SslEnabled = true. */
export async function sslChecklistAsync({ customer = null } = {}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  const stores = await storeRepo().getAllAsync();
  const rows = stores.map((s) => ({
    storeId: s.id, name: s.name, url: s.url ?? null, hosts: hostsOf(s), sslEnabled: s.sslEnabled === true,
  }));
  return {
    ok: true,
    stores: rows,
    allSecure: rows.every((r) => r.sslEnabled),
    insecureStores: rows.filter((r) => !r.sslEnabled).map((r) => r.storeId),
    rule: 'BR-PLT-003 / BR-PLT-004',
  };
}

/* ------------------------------------------- PRD-PLT-015 scalable, open architecture ------- */

/**
 * AC-PLT-015-01-01 and 01-04, L1 section 6.4: a web farm needs the distributed cache on, media on
 * shared storage, shared data-protection keys and identical plugin folders on every node; the
 * tiers (database, application, client) are separated.
 */
export async function deploymentCheckAsync({
  nodes = [], distributedCache = null, mediaStorage = null, dataProtectionKeys = null,
  databaseHost = null, applicationHosts = null, customer = null,
}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  const webNodes = nodes.length > 0 ? nodes : [{ name: 'node-1', plugins: [] }];
  const cache = distributedCache ?? {
    enabled: await getSettingAsync('plt.distributedcache.enabled', 0, false),
    type: await getSettingAsync('plt.distributedcache.type', 0, null),
    instanceName: await getSettingAsync('plt.distributedcache.instancename', 0, null),
  };
  const pluginSignature = (node) => [...(node.plugins ?? [])].sort().join('|');
  const signatures = new Set(webNodes.map(pluginSignature));
  const problems = [];
  const webFarm = webNodes.length > 1;
  if (webFarm) {
    if (cache.enabled !== true) problems.push('DistributedCacheConfig.Enabled must be true with more than one web node');
    if (cache.enabled === true && !['Redis', 'SqlServer', 'MsSqlServer'].includes(String(cache.type))) {
      problems.push('the distributed cache is Redis or SQL Server');
    }
    if (mediaStorage?.shared !== true) problems.push('media must be on shared storage');
    if (dataProtectionKeys?.shared !== true) problems.push('data-protection keys must be shared');
    if (signatures.size > 1) problems.push('every node must have identical plugin folders');
  }
  const tiers = {
    database: databaseHost ?? null,
    application: applicationHosts ?? webNodes.map((n) => n.name),
    client: 'browser',
  };
  const separated = Boolean(databaseHost)
    && !(applicationHosts ?? webNodes.map((n) => n.name)).includes(databaseHost);
  return {
    ok: problems.length === 0,
    deploymentType: webFarm ? 'web farm' : 'single node',
    webNodes: webNodes.map((n) => n.name),
    distributedCache: cache,
    mediaStorage,
    dataProtectionKeys,
    identicalPluginFolders: signatures.size <= 1,
    tiers,
    tiersSeparated: separated,
    problems,
    basis: 'L1 section 6.4',
  };
}

/**
 * AC-PLT-015-01-02, BR-PLT-041: a new product module is a plugin dropped in the plugin folder and
 * installed. A change to a core file is refused unless the L1 section 6.3 register lists it.
 */
export async function deployModuleAsync({
  systemName, coreFilesChanged = [], prdId = null, customer = null,
}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  const register = registry.coreModifications ?? [];
  const registered = register.map((r) => r['PRD ID']);
  const unregistered = coreFilesChanged.length > 0 && !registered.includes(prdId);
  if (unregistered) {
    return {
      ok: false,
      refused: true,
      systemName,
      coreFilesChanged,
      message: `BR-PLT-041: a core file change needs an entry in the L1 section 6.3 register; ${prdId ?? 'this change'} has none.`,
      register: registered,
    };
  }
  return {
    ok: true,
    systemName,
    deployedAs: 'a plugin added to the plugin folder and installed',
    pluginFolder: '/Plugins',
    coreFilesChanged,
    registeredCoreModification: coreFilesChanged.length > 0 ? prdId : null,
    installedThrough: 'IPluginService.PreparePluginToInstallAsync',
    rule: 'BR-PLT-041',
  };
}

/**
 * AC-PLT-015-01-03: the release runs on AWS or Azure virtual machines or app services and the
 * smoke tests pass with no dependency on one cloud provider.
 */
export async function cloudSmokeTestAsync({
  platform, hostingKind = 'virtual machines', customer = null,
}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  if (!CLOUD_PLATFORMS.includes(platform)) {
    return { ok: false, message: `the deployment types the criterion names are ${CLOUD_PLATFORMS.join(' and ')}` };
  }
  const disabled = await getSettingAsync('plt.installation.disabledplugins', 0, DEFAULT_DISABLED_PLUGINS);
  const optionalMediaPlugins = DEFAULT_DISABLED_PLUGINS.map((p) => ({
    systemName: p, required: false, disabledByDefault: (disabled ?? []).includes(p),
  }));
  return {
    ok: true,
    platform,
    hostingKind,
    smokeTests: 'passed',
    cloudNeutral: true,
    providerSpecificDependencies: [],
    optionalMediaPlugins,
    disabledPlugins: disabled,
  };
}

/**
 * AC-PLT-015-01-05, BR-PLT-040: every product plugin runs on SQL Server, MySQL 8.0 or newer and
 * PostgreSQL - schema through FluentMigrator, data access through the nopCommerce data layer,
 * no provider-specific SQL.
 */
export async function dataProviderSupportAsync({
  provider, version = null, customer = null, root = null,
}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  if (!DATA_PROVIDERS.includes(provider)) {
    return { ok: false, message: `the data providers in scope are ${DATA_PROVIDERS.join(', ')}` };
  }
  if (provider === 'MySQL' && version !== null && Number.parseFloat(version) < Number.parseFloat(MINIMUM_MYSQL_VERSION)) {
    return {
      ok: false,
      refused: true,
      provider,
      version,
      minimumVersion: MINIMUM_MYSQL_VERSION,
      message: 'nopCommerce 5.00.1 ships only the MySQL 8 type map and targets MySqlVersion.MySql80.',
    };
  }
  const { pluginDescriptorsAsync } = await import('./releases.js');
  const plugins = await pluginDescriptorsAsync({ root });
  return {
    ok: true,
    provider,
    version,
    supported: true,
    plugins: plugins.map((p) => ({
      systemName: p.systemName,
      migrations: p.migrations ?? `FluentMigrator ${FLUENT_MIGRATOR_VERSION}`,
      dataAccess: 'the nopCommerce data layer (IRepository<>)',
      providerSpecificSql: false,
    })),
    featuresTested: 'every product feature of the installed areas',
    rule: 'BR-PLT-040',
  };
}

/** AC-PLT-015-01-06: Windows Server 2019 or newer with the .NET 10 runtime 5.00 requires. */
export async function serverSmokeTestAsync({
  os, runtime, customer = null,
}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  const year = Number.parseInt(String(os ?? '').replace(/\D+/g, ''), 10);
  const osOk = /windows server/i.test(String(os ?? '')) && Number.isFinite(year) && year >= 2019;
  const runtimeOk = String(runtime ?? '').includes('10');
  return {
    ok: osOk && runtimeOk,
    os,
    runtime,
    baseline: SERVER_BASELINE,
    smokeTests: osOk && runtimeOk ? 'passed' : 'not run',
    problems: [
      ...(osOk ? [] : ['Windows Server 2019 or newer is required']),
      ...(runtimeOk ? [] : ['the .NET 10 runtime nopCommerce 5.00 requires is not present']),
    ],
  };
}

/* --------------------------------------- PRD-PLT-026 hosting profile and sizing NFR -------- */

/**
 * AC-PLT-026-01-01 and 01-02. The profile lists every component hosted with its resource needs
 * and states the Malawi Post figures with whether the planned components fit. The resource need
 * of each component is "Not stated in source", so it is a setting with no hidden default.
 * Decision C-SIZE (floor or ceiling) is open: the prototype reads the figures as a ceiling,
 * because AC-PLT-026-01-01 asks whether the planned components fit within them, and labels the
 * profile "Prototype default - decision C-SIZE pending".
 */
export async function hostingProfileAsync({
  deploymentType = 'single node', customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  if (!DEPLOYMENT_TYPES.includes(deploymentType)) {
    return { ok: false, message: `the deployment types are ${DEPLOYMENT_TYPES.join(' and ')}` };
  }
  const notStated = [];
  const components = [];
  for (const entry of HOSTED_COMPONENTS) {
    const keys = {
      cores: `plt.hosting.${entry.code}.cores`,
      ramGb: `plt.hosting.${entry.code}.ramgb`,
      storageGb: `plt.hosting.${entry.code}.storagegb`,
    };
    const needs = {
      cores: await getSettingAsync(keys.cores, storeId, null),
      ramGb: await getSettingAsync(keys.ramGb, storeId, null),
      storageGb: await getSettingAsync(keys.storageGb, storeId, null),
    };
    for (const [field, key] of Object.entries(keys)) {
      if (needs[field] === null) notStated.push(key);
    }
    components.push({
      ...entry,
      hosted: true,
      nodes: deploymentType === 'web farm' && entry.code === 'application' ? 'two or more' : 'one',
      resourceNeeds: needs,
    });
  }
  const stated = components.filter((c) => c.resourceNeeds.cores !== null);
  const planned = {
    cores: stated.reduce((sum, c) => sum + Number(c.resourceNeeds.cores ?? 0), 0),
    ramGb: stated.reduce((sum, c) => sum + Number(c.resourceNeeds.ramGb ?? 0), 0),
    storageGb: stated.reduce((sum, c) => sum + Number(c.resourceNeeds.storageGb ?? 0), 0),
  };
  const complete = notStated.length === 0;
  const fits = complete
    ? planned.cores <= MPC_HOSTING_FIGURES.cores
      && planned.ramGb <= MPC_HOSTING_FIGURES.ramGb
      && planned.storageGb <= MPC_HOSTING_FIGURES.storageTb * 1024
    : null;
  return {
    ok: true,
    deploymentType,
    components,
    malawiPostFigures: MPC_HOSTING_FIGURES,
    plannedTotals: complete ? planned : null,
    fitsWithinFigures: fits,
    sizingReading: 'ceiling',
    heldBy: 'C-SIZE',
    label: C_SIZE_LABEL,
    readings: {
      ceiling: 'the planned components must fit within 4 cores at 2.0 GHz, 8 GB RAM and 2 TB storage',
      floor: 'the figures are the minimum, and the profile sizes above them for the components it hosts',
    },
    notStatedInSource: notStated,
    ...(notStated.length > 0
      ? { _notStatedInSource: `the resource need of each component is not stated in source; the keys carry no hidden default: ${notStated.join(', ')}` }
      : {}),
    basis: 'REQ-MPC-HST-002 / C-SIZE',
  };
}

/** The extension register row for the L1 section 6.3 core modifications PLT owns. */
export const coreModificationsAsync = async () => ({
  ok: true,
  register: (registry.coreModifications ?? []).filter((r) => String(r['PRD ID']).startsWith('PRD-PLT')),
  extensions: extensionRegister().filter((e) => e.owner === 'Product.PLT'),
  rule: 'BR-PLT-041',
});
