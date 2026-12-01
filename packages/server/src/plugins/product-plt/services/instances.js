// PRD-PLT-001 Client instance provisioning and PRD-PLT-002 Client data isolation.
//
// Spec: docs/prd/modules/PRD-PLT.md section 7.1 and 7.2, SM-PLT-01, BR-PLT-001 to BR-PLT-004,
// BR-PLT-013, BR-PLT-095, AUD-PLT-001.
//
// The provisioning pipeline itself is an external system (section 12.1); IC-PLT-05 defines only
// what the product exposes to it, so the pipeline is a mock under packages/mocks (P-3) and this
// service is the product side: the InstanceProfile row, the lifecycle state machine, the UAT
// sign-off gate, the go-live checklist and the isolation checklist.
//
// Nothing is invented: every checklist item below is quoted from BR-PLT-004 and every isolation
// item from BR-PLT-003. Values the sources do not state (the archive period) are settings with
// no hidden default.

import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { publishAsync } from '../../../core/events.js';

const now = () => new Date().toISOString();
const profileRepo = () => repository('InstanceProfile');
const runRepo = () => repository('ProvisioningRun');
const accountRepo = () => plainRepository('InstanceAccount');
const recordRepo = () => plainRepository('InstanceRecord');

export const INSTANCE_ROLES = ['Live', 'Test'];
export const MANAGE_INSTANCE = 'Platform.Core.Instance.CreateEditDelete';
export const RELEASES_VIEW = 'Platform.Core.Releases.View';

/** SM-PLT-01. Only these transitions are allowed; any other is rejected and logged. */
export const INSTANCE_STATE = {
  provisioning: 'Provisioning',
  provisioningFailed: 'ProvisioningFailed',
  active: 'Active',
  suspended: 'Suspended',
  archived: 'Archived',
  restored: 'Restored',
};

const ALLOWED = {
  [INSTANCE_STATE.provisioning]: [INSTANCE_STATE.active, INSTANCE_STATE.provisioningFailed],
  [INSTANCE_STATE.provisioningFailed]: [INSTANCE_STATE.provisioning],
  [INSTANCE_STATE.active]: [INSTANCE_STATE.suspended, INSTANCE_STATE.archived],
  [INSTANCE_STATE.suspended]: [INSTANCE_STATE.active, INSTANCE_STATE.archived],
  [INSTANCE_STATE.archived]: [INSTANCE_STATE.restored],
  [INSTANCE_STATE.restored]: [INSTANCE_STATE.active],
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/**
 * BR-PLT-004 go-live checklist, quoted item by item. A live instance is set Active only when
 * every item is recorded as passed.
 */
export const GO_LIVE_CHECKLIST = [
  { code: 'https', item: 'HTTPS on every store (Store.SslEnabled true)', basis: 'BR-PLT-004' },
  { code: 'forwarded-headers', item: 'forwarded headers set when TLS ends at a proxy (HostingConfig.UseProxy, ForwardedProtoHeaderName, ForwardedForHeaderName, KnownProxies or KnownNetworks)', basis: 'BR-PLT-004' },
  { code: 'tls-versions', item: 'TLS versions and ciphers', basis: 'BR-PLT-004' },
  { code: 'encryption-at-rest', item: 'encryption at rest for database, files and backups', basis: 'BR-PLT-004' },
  { code: 'waf', item: 'web application firewall and DDoS protection in front', basis: 'BR-PLT-004' },
  { code: 'audit-login', item: 'an application database login with insert and select only on audit tables', basis: 'BR-PLT-004 / SEC-004' },
  { code: 'hosting-region', item: 'hosting region per DP-01', basis: 'BR-PLT-004' },
  { code: 'distributed-cache', item: 'DistributedCacheConfig.Enabled when more than one web node', basis: 'BR-PLT-004' },
  { code: 'single-checkout-node', item: 'until PLT-027 idempotency keys are delivered, checkout is served by one web node only (the native placement lock is per host)', basis: 'BR-PLT-004 / CHK-008' },
];

/** BR-PLT-003 isolation checklist, quoted item by item. */
export const ISOLATION_CHECKLIST = [
  { code: 'database', item: 'own database and connection string' },
  { code: 'appdata', item: 'own App_Data (appsettings.json, plugins.json, DataProtectionKeys)' },
  { code: 'media', item: 'own media storage' },
  { code: 'credentials', item: 'own credentials' },
  { code: 'cache-instance-name', item: 'a shared Redis or SQL Server cache server is allowed only with a unique DistributedCacheConfig.InstanceName per instance' },
  { code: 'ssl', item: 'Store.SslEnabled true for every store' },
  { code: 'stores', item: 'stores never separate two clients' },
];

/**
 * The native default DistributedCacheConfig.InstanceName. AC-PLT-002-01-02: it is never used,
 * because two instances sharing a cache server would then read each other's keys and locks.
 */
export const NATIVE_CACHE_INSTANCE_NAME = 'nopCommerce';

/** The provisioning steps the pipeline drives through IC-PLT-05 (section 12.2). */
export const PROVISIONING_STEPS = [
  'create database',
  'write App_Data/appsettings.json connection string',
  'create App_Data folder (plugins.json, DataProtectionKeys)',
  'deploy the product release',
  'run the nopCommerce installation',
  'apply the client pack set',
];

const profileFor = async (instanceCode) => profileRepo().getOneAsync((p) => p.instanceCode === instanceCode);

const resourcesOf = (instanceCode, clientCode, role) => ({
  databaseName: `nop_${clientCode}_${role}`.toLowerCase(),
  connectionString: `Server=db-${clientCode}-${role};Database=nop_${clientCode}_${role};User Id=app_${clientCode}_${role}`.toLowerCase(),
  appDataPath: `/srv/${instanceCode}/App_Data`,
  pluginsJsonPath: `/srv/${instanceCode}/App_Data/plugins.json`,
  dataProtectionKeysPath: `/srv/${instanceCode}/App_Data/DataProtectionKeys`,
  mediaPath: `/srv/${instanceCode}/wwwroot/images`,
  cacheInstanceName: instanceCode,
});

/**
 * AC-PLT-001-01-01 / 01-02 / 01-04 / 01-05, BR-PLT-001, BR-PLT-003.
 * One provisioning request creates two installations, live and test, on the same product release.
 * The pipeline mock drives the steps; a failing step stops the run (ProvisioningFailed) and no
 * live instance is set Active.
 */
export async function provisionAsync({
  clientCode, release, packSet = [], customer = null, failAtStep = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  if (!clientCode) return { ok: false, message: 'the client code is required' };
  if (!release) return { ok: false, message: 'the product release version is required' };

  const pipeline = providers('IC-PLT-05')[0] ?? null;
  const run = await runRepo().insertAsync({
    clientCode,
    release,
    packSet,
    requestedBy: customer?.email ?? null,
    startedOnUtc: now(),
    steps: [],
    status: 'Running',
  });

  const created = [];
  const steps = [];
  let failed = null;

  for (const role of INSTANCE_ROLES) {
    const instanceCode = `${clientCode}-${role}`.toUpperCase();
    const res = resourcesOf(instanceCode, clientCode, role);
    const profile = await profileRepo().insertAsync({
      instanceCode,
      clientCode,
      role,
      status: INSTANCE_STATE.provisioning,
      releaseVersion: release,
      packSet,
      ...res,
      uatSignOffRef: null,
      uatSignedBy: null,
      uatSignedOnUtc: null,
      statusHistory: [{ status: INSTANCE_STATE.provisioning, onUtc: now(), reason: 'provisioning started' }],
      goLiveChecklist: [],
      holdsProductionData: role === 'Live',
      credentialsEnteredPerInstance: true,
      storeClosedBeforeSuspension: null,
      createdOnUtc: now(),
    });
    created.push(profile);

    for (const step of PROVISIONING_STEPS) {
      if (failAtStep && step === failAtStep) {
        failed = { instanceCode, step };
        steps.push({ instanceCode, step, result: 'failed' });
        break;
      }
      // the installer installs only the plugins of the release folder that InstallationConfig
      // .DisabledPlugins does not list, then the PLT plugin applies the pack set (AC-PLT-001-01-02)
      let detail = null;
      if (step === 'run the nopCommerce installation') {
        const disabled = await getSettingAsync('plt.installation.disabledplugins', 0, null);
        const folder = pipeline ? await pipeline.releasePluginsAsync({ release }) : [];
        const installed = folder.filter((p) => !(disabled ?? []).includes(p));
        detail = { releasePlugins: folder, disabledPlugins: disabled ?? [], installedPlugins: installed };
      }
      if (step === 'apply the client pack set') {
        detail = { appliedPackSet: packSet };
        await profileRepo().updateAsync({ ...await profileFor(instanceCode), appliedPackSet: packSet });
      }
      steps.push({
        instanceCode, step, result: 'done', ...(detail ? { detail } : {}),
      });
    }
    if (failed) break;
  }

  if (failed) {
    const profile = await profileFor(failed.instanceCode);
    await transitionAsync({
      profile,
      to: INSTANCE_STATE.provisioningFailed,
      reason: `the step "${failed.step}" failed`,
      actor: customer,
      storeId,
    });
    const report = {
      failedStep: failed.step,
      instanceCode: failed.instanceCode,
      resourcesAlreadyCreated: created.map((c) => ({
        instanceCode: c.instanceCode, databaseName: c.databaseName, appDataPath: c.appDataPath,
      })),
      to: 'the platform team',
    };
    await runRepo().updateAsync({
      ...run, steps, status: 'Failed', endedOnUtc: now(), report,
    });
    return {
      ok: false,
      status: 'ProvisioningFailed',
      failedStep: failed.step,
      report,
      instances: await instancesAsync({ clientCode }),
      liveActivated: false,
      message: `Provisioning stopped at "${failed.step}". Nothing was activated.`,
    };
  }

  // the test instance reaches Active first (AC-PLT-001-01-03)
  const test = await profileFor(`${clientCode}-TEST`.toUpperCase());
  await transitionAsync({
    profile: test, to: INSTANCE_STATE.active, reason: 'all provisioning steps succeeded', actor: customer, storeId,
  });

  await runRepo().updateAsync({
    ...run, steps, status: 'Completed', endedOnUtc: now(),
  });
  return {
    ok: true,
    run: await runRepo().getByIdAsync(run.id),
    steps,
    instances: await instancesAsync({ clientCode }),
    rule: 'BR-PLT-001 / BR-PLT-003',
  };
}

/** SM-PLT-01: record a transition, its side effect and AUD-PLT-001. */
async function transitionAsync({
  profile, to, reason, actor = null, storeId = 1, extra = {},
}) {
  const from = profile.status;
  const updated = await profileRepo().updateAsync({
    ...profile,
    ...extra,
    status: to,
    statusHistory: [...(profile.statusHistory ?? []), {
      status: to, from, onUtc: now(), reason, by: actor?.email ?? 'provisioning pipeline',
    }],
  });
  await auditAsync({
    event: 'AUD-PLT-001',
    area: 'PLT',
    feature: 'PRD-PLT-001',
    entity: 'InstanceProfile',
    entityId: profile.id,
    actor: actor?.email ?? 'provisioning pipeline',
    before: { status: from },
    after: { status: to },
    reason,
    storeId,
    fields: { signOffReference: updated.uatSignOffRef ?? null },
  });
  // BR-PLT-096: messages about instance status are sent by the pipeline, outside the instance,
  // to the platform team and the client contact, never to customers.
  const pipeline = providers('IC-PLT-05')[0] ?? null;
  const notified = pipeline
    ? await pipeline.notifyAsync({
      instanceCode: profile.instanceCode, status: to, reason, to: ['client contact', 'platform team'],
    })
    : null;
  await publishAsync('Platform.InstanceStatusChanged', {
    instanceCode: profile.instanceCode, from, to, reason,
  });
  return { profile: updated, notified };
}

/** AC-PLT-001-01-03: the sign-off is a reference, a person and a date on the live instance. */
export async function recordUatSignOffAsync({
  instanceCode, reference, signedBy, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const profile = await profileFor(instanceCode);
  if (!profile) return { ok: false, message: `no instance ${instanceCode}` };
  if (!reference || !signedBy) {
    return { ok: false, message: 'a UAT sign-off records a reference, the person who signed and the date' };
  }
  const updated = await profileRepo().updateAsync({
    ...profile, uatSignOffRef: reference, uatSignedBy: signedBy, uatSignedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-PLT-001',
    area: 'PLT',
    feature: 'PRD-PLT-001',
    entity: 'InstanceProfile',
    entityId: profile.id,
    actor: customer?.email ?? null,
    after: { uatSignOffRef: reference, uatSignedBy: signedBy },
    note: 'UAT sign-off recorded',
    storeId,
  });
  return { ok: true, instance: updated, rule: 'BR-PLT-002' };
}

/**
 * AC-PLT-001-01-06: each checklist item is recorded as passed or failed with evidence, and the
 * instance cannot be set Active while an item is failed (BR-PLT-004).
 */
export async function runGoLiveChecklistAsync({
  instanceCode, results = {}, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const profile = await profileFor(instanceCode);
  if (!profile) return { ok: false, message: `no instance ${instanceCode}` };
  const checklist = GO_LIVE_CHECKLIST.map((entry) => {
    const given = results[entry.code] ?? null;
    return {
      ...entry,
      result: given?.result ?? 'not checked',
      evidence: given?.evidence ?? null,
      checkedBy: given ? (customer?.email ?? null) : null,
      checkedOnUtc: given ? now() : null,
    };
  });
  const failed = checklist.filter((c) => c.result !== 'passed');
  const updated = await profileRepo().updateAsync({ ...profile, goLiveChecklist: checklist });
  return {
    ok: true,
    instance: updated,
    checklist,
    allPassed: failed.length === 0,
    failedItems: failed.map((f) => f.code),
    rule: 'BR-PLT-004',
  };
}

/**
 * SM-PLT-01. The live instance can be set Active only when its test instance is Active, the UAT
 * sign-off is recorded (BR-PLT-002) and the go-live checklist passed (BR-PLT-004); a refusal
 * carries Plt.InstanceNotSignedOff (AC-PLT-001-01-03).
 */
export async function setStatusAsync({
  instanceCode, status, reason = null, customer = null, storeId = 1, smokeTestPassed = null,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const profile = await profileFor(instanceCode);
  if (!profile) return { ok: false, message: `no instance ${instanceCode}` };
  const allowed = ALLOWED[profile.status] ?? [];
  if (!allowed.includes(status)) {
    await auditAsync({
      event: 'AUD-PLT-001',
      area: 'PLT',
      feature: 'PRD-PLT-001',
      entity: 'InstanceProfile',
      entityId: profile.id,
      actor: customer?.email ?? null,
      outcome: 'rejected',
      before: { status: profile.status },
      after: { status },
      note: 'SM-PLT-01 does not allow this transition',
      storeId,
    });
    return {
      ok: false,
      rejected: true,
      from: profile.status,
      to: status,
      allowed,
      stateModel: 'SM-PLT-01',
      message: `SM-PLT-01: ${profile.status} to ${status} is not an allowed transition.`,
    };
  }

  if (status === INSTANCE_STATE.active && profile.role === 'Live'
      && profile.status === INSTANCE_STATE.provisioning) {
    const test = await profileRepo().getOneAsync(
      (p) => p.clientCode === profile.clientCode && p.role === 'Test',
    );
    const gate = [];
    if (test?.status !== INSTANCE_STATE.active) gate.push('the test instance is not Active');
    if (!profile.uatSignOffRef) gate.push('no UAT sign-off is recorded');
    const failedItems = (profile.goLiveChecklist ?? []).filter((c) => c.result !== 'passed');
    if ((profile.goLiveChecklist ?? []).length === 0) gate.push('the go-live checklist has not been run');
    else if (failedItems.length > 0) gate.push(`the go-live checklist has failed items: ${failedItems.map((f) => f.code).join(', ')}`);
    if (gate.length > 0) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Plt.InstanceNotSignedOff',
        message: resource('Plt.InstanceNotSignedOff'),
        reasons: gate,
        rule: 'BR-PLT-002 / BR-PLT-004',
        status: profile.status,
      };
    }
  }

  if (status === INSTANCE_STATE.suspended) return suspendAsync({ profile, reason, customer, storeId });
  if (status === INSTANCE_STATE.active && profile.status === INSTANCE_STATE.suspended) {
    return reactivateAsync({ profile, reason, customer, storeId });
  }
  if (status === INSTANCE_STATE.archived) return archiveInstanceAsync({ profile, reason, customer, storeId });
  if (status === INSTANCE_STATE.restored) return restoreInstanceAsync({ profile, reason, customer, storeId });
  if (status === INSTANCE_STATE.active && profile.status === INSTANCE_STATE.restored) {
    if (smokeTestPassed !== true) {
      return {
        ok: false,
        refused: true,
        message: 'SM-PLT-01: a Restored instance becomes Active only after a smoke test passes.',
        status: profile.status,
      };
    }
  }
  const out = await transitionAsync({
    profile, to: status, reason: reason ?? 'status changed', actor: customer, storeId,
  });
  return { ok: true, instance: out.profile, notified: out.notified, stateModel: 'SM-PLT-01' };
}

/**
 * AC-PLT-001-02-01, BR-PLT-095: a Suspended instance closes every store; users holding
 * PublicStore.AccessClosedStore keep access.
 */
async function suspendAsync({
  profile, reason, customer, storeId,
}) {
  if (!reason) return { ok: false, message: 'a reason is required to suspend an instance' };
  const stores = await repository('Store').getAllAsync();
  const before = {};
  for (const store of stores) {
    before[store.id] = await getSettingAsync('storeinformationsettings.storeclosed', store.id, false);
    await saveSettingAsync('storeinformationsettings.storeclosed', true, store.id, 'instance suspended');
  }
  const out = await transitionAsync({
    profile,
    to: INSTANCE_STATE.suspended,
    reason,
    actor: customer,
    storeId,
    extra: { storeClosedBeforeSuspension: before },
  });
  return {
    ok: true,
    instance: out.profile,
    notified: out.notified,
    storeClosed: Object.fromEntries(stores.map((s) => [s.id, true])),
    accessKeptBy: 'PublicStore.AccessClosedStore',
    rule: 'BR-PLT-095',
  };
}

/** AC-PLT-001-02-02: StoreClosed returns to the value recorded before suspension. */
async function reactivateAsync({
  profile, reason, customer, storeId,
}) {
  const before = profile.storeClosedBeforeSuspension ?? {};
  const restoredTo = {};
  for (const [id, value] of Object.entries(before)) {
    await saveSettingAsync('storeinformationsettings.storeclosed', value, Number(id), 'instance re-activated');
    restoredTo[id] = value;
  }
  const out = await transitionAsync({
    profile,
    to: INSTANCE_STATE.active,
    reason: reason ?? 're-activated',
    actor: customer,
    storeId,
    extra: { storeClosedBeforeSuspension: null },
  });
  return {
    ok: true, instance: out.profile, notified: out.notified, storeClosedRestoredTo: restoredTo, rule: 'BR-PLT-095',
  };
}

/**
 * AC-PLT-001-02-03: a final backup is taken and verified (PLT-016), the application is stopped
 * and the database is kept for the archive period (setting, default not stated).
 */
async function archiveInstanceAsync({
  profile, reason, customer, storeId,
}) {
  const { takeBackupAsync } = await import('./monitoring.js');
  const backup = await takeBackupAsync({
    instanceCode: profile.instanceCode, kind: 'final', verify: true, customer, storeId,
  });
  if (!backup.ok || backup.verified !== true) {
    return {
      ok: false,
      refused: true,
      message: 'SM-PLT-01: an instance is archived only when the final backup is verified.',
      backup,
    };
  }
  const archivePeriod = await getSettingAsync('plt.instance.archiveperioddays', 0, null);
  const out = await transitionAsync({
    profile,
    to: INSTANCE_STATE.archived,
    reason: reason ?? 'archived',
    actor: customer,
    storeId,
    extra: {
      applicationStopped: true,
      archiveBackupId: backup.backup.id,
      databaseKeptUntilUtc: archivePeriod
        ? new Date(Date.now() + archivePeriod * 86400000).toISOString()
        : null,
    },
  });
  return {
    ok: true,
    instance: out.profile,
    notified: out.notified,
    finalBackup: backup.backup,
    applicationStopped: true,
    archivePeriodDays: archivePeriod,
    ...(archivePeriod === null
      ? { _notStatedInSource: 'plt.instance.archiveperioddays - the archive period of archived instances is a pipeline setting, "Not stated" in PRD-PLT section 10.2' }
      : {}),
  };
}

/** AC-PLT-001-02-04: the database and App_Data are restored from the archive backup. */
async function restoreInstanceAsync({
  profile, reason, customer, storeId,
}) {
  const { backupAsync } = await import('./monitoring.js');
  const backup = profile.archiveBackupId ? await backupAsync(profile.archiveBackupId) : null;
  if (!backup) {
    return { ok: false, refused: true, message: 'SM-PLT-01: a restore needs the archive backup.' };
  }
  const out = await transitionAsync({
    profile,
    to: INSTANCE_STATE.restored,
    reason: reason ?? 'restored from the archive backup',
    actor: customer,
    storeId,
    extra: { applicationStopped: false },
  });
  return {
    ok: true,
    instance: out.profile,
    restored: { database: backup.databaseName ?? profile.databaseName, appData: profile.appDataPath },
    fromBackupId: backup.id,
    nextStatus: 'Active after a smoke test passes',
  };
}

export const instancesAsync = async (filter = {}) => (await profileRepo().getAllAsync())
  .filter((p) => (filter.clientCode ? p.clientCode === filter.clientCode : true))
  .map((p) => ({ ...p }));

export const instanceAsync = (instanceCode) => profileFor(instanceCode);
export const provisioningRunsAsync = () => runRepo().getAllAsync();

/* ------------------------------------------------- PRD-PLT-002 client data isolation ------ */

/**
 * AC-PLT-002-01-01 / 01-02, BR-PLT-003: the isolation checklist per instance, and the proof that
 * no item is shared between two clients.
 */
export async function isolationReportAsync({ customer = null } = {}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  const instances = await profileRepo().getAllAsync();
  const stores = await repository('Store').getAllAsync();
  const sslPerStore = {};
  for (const store of stores) {
    sslPerStore[store.id] = await getSettingAsync('store.sslenabled', store.id, null);
  }
  const rows = [];
  for (const instance of instances) {
    rows.push({
      instanceCode: instance.instanceCode,
      clientCode: instance.clientCode,
      role: instance.role,
      connectionString: instance.connectionString,
      appDataPath: instance.appDataPath,
      dataProtectionKeysPath: instance.dataProtectionKeysPath,
      mediaPath: instance.mediaPath,
      cacheInstanceName: instance.cacheInstanceName,
      credentialsEnteredPerInstance: instance.credentialsEnteredPerInstance === true,
    });
  }
  const shared = [];
  for (const field of ['connectionString', 'appDataPath', 'dataProtectionKeysPath', 'mediaPath', 'cacheInstanceName']) {
    const seen = new Map();
    for (const row of rows) {
      const key = row[field];
      if (seen.has(key)) shared.push({ field, value: key, instances: [seen.get(key), row.instanceCode] });
      else seen.set(key, row.instanceCode);
    }
  }
  const nativeDefaultUsed = rows.filter((r) => r.cacheInstanceName === NATIVE_CACHE_INSTANCE_NAME);
  return {
    ok: true,
    checklist: ISOLATION_CHECKLIST,
    instances: rows,
    sharedItems: shared,
    isolated: shared.length === 0 && nativeDefaultUsed.length === 0,
    cacheInstanceNamesUnique: new Set(rows.map((r) => r.cacheInstanceName)).size === rows.length,
    nativeCacheInstanceNameUsedBy: nativeDefaultUsed.map((r) => r.instanceCode),
    storeSslEnabled: sslPerStore,
    rule: 'BR-PLT-003',
  };
}

/**
 * AC-PLT-002-01-03: a client needing a B2B and a B2C storefront gets two stores of one
 * installation; a store is never used to separate two clients, because stores share one database
 * and admin users are not limited by store.
 */
export async function storeSeparationCheckAsync({ storefronts = [], clientCode = null } = {}) {
  const instances = await profileRepo().getAllAsync();
  const clients = new Set(storefronts.map((s) => s.clientCode ?? clientCode).filter(Boolean));
  const refused = clients.size > 1;
  return {
    ok: !refused,
    refused,
    storefronts: storefronts.map((s) => ({
      ...s, storeOfInstallation: refused ? null : (clientCode ?? s.clientCode),
    })),
    clients: [...clients],
    message: refused
      ? 'Stores never separate two clients: stores share one database and admin users are not limited by store. Provision one installation per client (BR-PLT-003).'
      : 'Both storefronts are stores of the same client installation (PLT-013).',
    installations: instances.filter((i) => (clientCode ? i.clientCode === clientCode : true))
      .map((i) => i.instanceCode),
    rule: 'BR-PLT-003 / PLT-013',
  };
}

/** The account register per instance: an account of client A does not exist on client B. */
export async function createInstanceAccountAsync({ instanceCode, email, password = 'demo' }) {
  const existing = await accountRepo().getOneAsync(
    (a) => a.instanceCode === instanceCode && a.email === email,
  );
  if (existing) return { ok: true, account: existing, created: false };
  const account = await accountRepo().insertAsync({
    instanceCode, email, password, createdOnUtc: now(),
  });
  return { ok: true, account, created: true };
}

/** A row that belongs to one instance only: used to prove AC-PLT-002-01-04. */
export async function writeInstanceRecordAsync({
  instanceCode, entity, entityId, values = {},
}) {
  return recordRepo().insertAsync({
    instanceCode, entity, entityId, values, createdOnUtc: now(),
  });
}

/**
 * AC-PLT-002-01-04: the same e-mail and password on another client's instance do not sign in,
 * and no customer, order or price of client A is returned by any page or API of client B.
 */
export async function signInAtInstanceAsync({ instanceCode, email, password }) {
  const account = await accountRepo().getOneAsync(
    (a) => a.instanceCode === instanceCode && a.email === email,
  );
  if (!account) {
    return {
      ok: false,
      signedIn: false,
      instanceCode,
      message: 'No account exists on this client installation. Sign-in failed.',
      rule: 'BR-PLT-003',
    };
  }
  const match = account.password === password;
  return {
    ok: match,
    signedIn: match,
    instanceCode,
    message: match ? 'Signed in.' : 'The password does not match.',
  };
}

export async function instanceDataAsync({ instanceCode, entity = null }) {
  const rows = await recordRepo().getAllAsync(
    (r) => r.instanceCode === instanceCode && (entity ? r.entity === entity : true),
  );
  return {
    ok: true, instanceCode, entity, rows, otherClientRows: 0,
  };
}
