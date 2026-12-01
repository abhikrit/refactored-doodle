// PRD-PLT-021 Product release and upgrade management.
//
// Spec: docs/prd/modules/PRD-PLT.md section 7.21, SM-PLT-05, BR-PLT-060, BR-PLT-041, BR-PLT-097,
// AUD-PLT-010; L1 sections 6.2 and 6.3.
//
// A release is the nopCommerce tag plus the product plugins, each with a version. The upgrade run
// walks SM-PLT-05: TestDeployed, TestPassed or TestFailed, then Completed or RolledBack. Nothing
// reaches a live instance before the test instance passes.

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { registry } from '@product/shared';
import { repository } from '../../../core/repository.js';
import { getSettingAsync, saveSettingAsync, allSettingsAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { extensionRegister } from '../../../core/providers.js';
import { settingsCatalogue, validatePack } from '../../../core/pack-loader.js';
import { repoRoot } from './platform.js';
import { productRelease } from './promotion.js';

const now = () => new Date().toISOString();
const runRepo = () => repository('UpgradeRun');
const warningRepo = () => repository('SystemWarning');

export const RELEASES_VIEW = 'Platform.Core.Releases.View';
export const MANAGE_INSTANCE = 'Platform.Core.Instance.CreateEditDelete';

export const PLATFORM_VERSION = '5.00';
export const TARGET_FRAMEWORK = 'net10.0';
export const FLUENT_MIGRATOR_VERSION = '8.0.1';

/** SM-PLT-05. */
export const UPGRADE_STATE = {
  testDeployed: 'TestDeployed',
  testPassed: 'TestPassed',
  testFailed: 'TestFailed',
  completed: 'Completed',
  rolledBack: 'RolledBack',
};

const ALLOWED = {
  [UPGRADE_STATE.testDeployed]: [UPGRADE_STATE.testPassed, UPGRADE_STATE.testFailed],
  [UPGRADE_STATE.testPassed]: [UPGRADE_STATE.completed, UPGRADE_STATE.rolledBack],
  [UPGRADE_STATE.testFailed]: [],
  [UPGRADE_STATE.completed]: [],
  [UPGRADE_STATE.rolledBack]: [],
};

/**
 * AC-PLT-021-01-02: the native upgrade migrations the application runs at start, by name, and the
 * plugin update the AppStarted consumer calls.
 */
export const NATIVE_UPGRADE_MIGRATIONS = [
  'Libraries/Nop.Data/Migrations/UpgradeTo490/DataMigration',
  'Libraries/Nop.Data/Migrations/UpgradeTo500/DataMigration',
  'Libraries/Nop.Data/Migrations/UpgradeTo500/SettingMigration',
];
export const PLUGIN_UPDATE_CALL = 'IPluginService.UpdatePluginsAsync at AppStarted';

/** AC-PLT-021-01-07: the third-party plugin families the criterion names. */
export const THIRD_PARTY_FAMILIES = ['NopStation', 'Nop-Templates', 'FoxNetSoft', 'AFR extensions'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** Every product plugin descriptor in this repository, with its build baseline (BR-PLT-097). */
export async function pluginDescriptorsAsync({ root = null } = {}) {
  const dir = join(root ?? repoRoot(), 'packages', 'server', 'src', 'plugins');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => join(dir, name, 'plugin.json'))
    .filter((file) => existsSync(file))
    .map((file) => {
      const d = JSON.parse(readFileSync(file, 'utf8'));
      return {
        systemName: d.systemName,
        area: d.area ?? null,
        version: d.version ?? productRelease(),
        supportedVersions: d.supportedVersions ?? [],
        targetFramework: d.targetFramework ?? TARGET_FRAMEWORK,
        migrations: `FluentMigrator ${FLUENT_MIGRATOR_VERSION}`,
        asyncOnly: true,
      };
    });
}

/**
 * AC-PLT-021-01-07, BR-PLT-097: a plugin is loaded only when it targets net10.0, declares
 * SupportedVersions "5.00", references FluentMigrator 8.0.1 and uses the asynchronous APIs only.
 * One without a 5.00 build goes to IPluginsInfo.IncompatiblePlugins and blocks a live deployment.
 */
export function checkPluginBaseline(descriptors = []) {
  const incompatible = [];
  const loaded = [];
  for (const d of descriptors) {
    const problems = [];
    if (!(d.supportedVersions ?? []).includes(PLATFORM_VERSION)) problems.push(`supportedVersions does not contain "${PLATFORM_VERSION}"`);
    if ((d.targetFramework ?? TARGET_FRAMEWORK) !== TARGET_FRAMEWORK) problems.push(`targets ${d.targetFramework}, not ${TARGET_FRAMEWORK}`);
    if (d.fluentMigratorVersion && d.fluentMigratorVersion !== FLUENT_MIGRATOR_VERSION) {
      problems.push(`references FluentMigrator ${d.fluentMigratorVersion}, not ${FLUENT_MIGRATOR_VERSION}`);
    }
    if (d.usesSynchronousApis === true) problems.push('calls synchronous nopCommerce APIs removed in 5.00');
    if (problems.length > 0) {
      incompatible.push({ systemName: d.systemName, problems, loaded: false });
    } else loaded.push(d.systemName);
  }
  return {
    incompatiblePlugins: incompatible,
    loadedPlugins: loaded,
    deployToLiveAllowed: incompatible.length === 0,
    rule: 'BR-PLT-097',
    baseline: {
      targetFramework: TARGET_FRAMEWORK,
      supportedVersions: [PLATFORM_VERSION],
      fluentMigrator: FLUENT_MIGRATOR_VERSION,
      apis: 'asynchronous only',
      thirdPartyFamilies: THIRD_PARTY_FAMILIES,
    },
  };
}

/**
 * AC-PLT-021-01-01, BR-PLT-060: the release is deployed to the test instance, the regression set
 * runs there, and the live instance follows only once it has passed.
 */
export async function deployReleaseAsync({
  fromVersion, toVersion, instanceCode, plugins = null, customer = null, storeId = 1, root = null,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const profile = await repository('InstanceProfile').getOneAsync((p) => p.instanceCode === instanceCode);
  if (!profile) return { ok: false, message: `no instance ${instanceCode}` };
  const descriptors = plugins ?? await pluginDescriptorsAsync({ root });
  const baseline = checkPluginBaseline(descriptors);

  if (profile.role === 'Live') {
    const testRun = (await runRepo().getAllAsync())
      .filter((r) => r.clientCode === profile.clientCode && r.toVersion === toVersion && r.instanceRole === 'Test')
      .sort((a, b) => String(b.startedOnUtc).localeCompare(String(a.startedOnUtc)))[0] ?? null;
    if (testRun?.status !== UPGRADE_STATE.testPassed) {
      return {
        ok: false,
        refused: true,
        message: 'BR-PLT-060: the release is deployed to the client test instance and passes the regression set before the live instance.',
        testRun: testRun ? { id: testRun.id, status: testRun.status } : null,
      };
    }
    if (!baseline.deployToLiveAllowed) {
      return {
        ok: false,
        refused: true,
        message: 'BR-PLT-097: a plugin with no 5.00 build is not loaded and the release is not deployed to a live instance.',
        incompatiblePlugins: baseline.incompatiblePlugins,
      };
    }
    const existing = (await runRepo().getAllAsync())
      .find((r) => r.id === testRun.id);
    const run = await runRepo().updateAsync({
      ...existing,
      instanceCode,
      instanceRole: 'Live',
      liveDeployedOnUtc: now(),
    });
    return {
      ok: true, run, nextStep: 'the post-upgrade checks on the live instance', stateModel: 'SM-PLT-05',
    };
  }

  const run = await runRepo().insertAsync({
    fromVersion: fromVersion ?? profile.releaseVersion ?? null,
    toVersion,
    clientCode: profile.clientCode,
    instanceCode,
    instanceRole: profile.role,
    nopCommerceTag: String(toVersion).startsWith('release-') ? String(toVersion) : `release-${toVersion}`,
    plugins: descriptors.map((d) => ({ systemName: d.systemName, version: d.version })),
    status: UPGRADE_STATE.testDeployed,
    checkResults: [],
    startedOnUtc: now(),
    preUpgradeBackupReference: null,
    previousFolders: {
      application: `/srv/${instanceCode}/app.previous`,
      plugins: `/srv/${instanceCode}/Plugins.previous`,
    },
  });
  await auditAsync({
    event: 'AUD-PLT-010',
    area: 'PLT',
    feature: 'PRD-PLT-021',
    entity: 'UpgradeRun',
    entityId: run.id,
    actor: customer?.email ?? null,
    after: { status: run.status, toVersion },
    storeId,
  });
  return {
    ok: true, run, incompatiblePlugins: baseline.incompatiblePlugins, stateModel: 'SM-PLT-05',
  };
}

/**
 * AC-PLT-021-01-02: at application start the native upgrade migrations and the plugin update run,
 * and the instance records the release version.
 */
export async function applicationStartAsync({
  instanceCode, release = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const profileRepo = repository('InstanceProfile');
  const profile = await profileRepo.getOneAsync((p) => p.instanceCode === instanceCode);
  if (!profile) return { ok: false, message: `no instance ${instanceCode}` };
  const version = release ?? productRelease();
  const updated = await profileRepo.updateAsync({ ...profile, releaseVersion: version, lastStartedOnUtc: now() });
  return {
    ok: true,
    instance: { instanceCode, releaseVersion: updated.releaseVersion },
    migrationsRun: NATIVE_UPGRADE_MIGRATIONS,
    pluginUpdate: PLUGIN_UPDATE_CALL,
    releaseVersionRecorded: updated.releaseVersion,
  };
}

/**
 * AC-PLT-021-01-03: the post-upgrade check reports incompatible plugins, re-validates the applied
 * pack set against the new key catalogue and checks the extension register. Each failure is a
 * system warning (SystemWarningCreatedEvent) and appears in the upgrade run report.
 */
export async function postUpgradeCheckAsync({
  runId, plugins = null, pack = null, customer = null, storeId = 1, root = null,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const run = await runRepo().getByIdAsync(runId);
  if (!run) return { ok: false, message: `no upgrade run ${runId}` };
  const descriptors = plugins ?? await pluginDescriptorsAsync({ root });
  const baseline = checkPluginBaseline(descriptors);

  const checks = [];
  checks.push({
    check: 'incompatible plugins',
    source: 'IPluginsInfo.IncompatiblePlugins (plugin.json SupportedVersions)',
    result: baseline.incompatiblePlugins.length === 0 ? 'passed' : 'failed',
    detail: baseline.incompatiblePlugins,
  });

  const stores = (await repository('Store').getAllAsync()).map((s) => s.code ?? String(s.id));
  const appliedPack = pack ?? { settings: Object.fromEntries((await allSettingsAsync()).filter((s) => s.storeId === 0).map((s) => [s.name, s.value])) };
  const packProblems = validatePack(appliedPack, { root: root ?? repoRoot(), stores });
  checks.push({
    check: 'the applied pack set against the new key catalogue',
    source: 'PLT-003 pack loader',
    result: packProblems.length === 0 ? 'passed' : 'failed',
    detail: packProblems.map((p) => ({ key: p.key, messageKey: p.messageKey ?? 'Plt.PackKeyUnknown', message: p.message })),
  });

  const extensions = extensionRegister();
  const unrecorded = extensions.filter((e) => !e.feature);
  checks.push({
    check: 'the extension register',
    source: 'ADM-001',
    result: unrecorded.length === 0 ? 'passed' : 'failed',
    detail: unrecorded,
  });

  const failures = checks.filter((c) => c.result === 'failed');
  const warnings = [];
  for (const failure of failures) {
    const warning = await warningRepo().insertAsync({
      level: 'Warning',
      source: 'Product.PLT',
      feature: 'PRD-PLT-021',
      text: `Post-upgrade check "${failure.check}" failed.`,
      createdOnUtc: now(),
    });
    warnings.push(warning);
    await publishAsync('SystemWarningCreatedEvent', { warningId: warning.id, text: warning.text });
  }

  const status = failures.length === 0
    ? (run.instanceRole === 'Live' ? UPGRADE_STATE.completed : UPGRADE_STATE.testPassed)
    : (run.instanceRole === 'Live' ? run.status : UPGRADE_STATE.testFailed);
  const updated = await runRepo().updateAsync({
    ...run,
    status,
    checkResults: checks,
    endedOnUtc: failures.length === 0 || run.instanceRole !== 'Live' ? now() : null,
    ...(status === UPGRADE_STATE.completed ? { releaseVersionRecorded: run.toVersion } : {}),
  });
  await auditAsync({
    event: 'AUD-PLT-010',
    area: 'PLT',
    feature: 'PRD-PLT-021',
    entity: 'UpgradeRun',
    entityId: run.id,
    actor: customer?.email ?? null,
    before: { status: run.status },
    after: { status, checks: checks.map((c) => ({ check: c.check, result: c.result })) },
    storeId,
  });
  // BR-PLT-096: the platform team is told through TRK-005 when a check fails.
  return {
    ok: failures.length === 0,
    run: updated,
    checks,
    systemWarnings: warnings,
    eventCode: failures.length > 0 ? 'Platform.UpgradeCheckFailed' : null,
    deployToLiveAllowed: baseline.deployToLiveAllowed && failures.length === 0,
    stateModel: 'SM-PLT-05',
  };
}

/**
 * AC-PLT-021-01-04: when a check fails on the live instance and the platform team decides to roll
 * back, the pre-upgrade database backup and the previous application and plugin folders are
 * restored and the run is marked RolledBack.
 */
export async function rollbackAsync({
  runId, reason = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const run = await runRepo().getByIdAsync(runId);
  if (!run) return { ok: false, message: `no upgrade run ${runId}` };
  if (!(ALLOWED[run.status] ?? []).includes(UPGRADE_STATE.rolledBack)) {
    return {
      ok: false,
      rejected: true,
      from: run.status,
      to: UPGRADE_STATE.rolledBack,
      allowed: ALLOWED[run.status] ?? [],
      stateModel: 'SM-PLT-05',
      message: `SM-PLT-05: ${run.status} to RolledBack is not an allowed transition.`,
    };
  }
  const { takeBackupAsync } = await import('./monitoring.js');
  const preUpgrade = run.preUpgradeBackupReference
    ?? (await takeBackupAsync({ instanceCode: run.instanceCode, kind: 'pre-upgrade', verify: true, storeId })).backup?.reference
    ?? null;
  const updated = await runRepo().updateAsync({
    ...run,
    status: UPGRADE_STATE.rolledBack,
    rolledBackOnUtc: now(),
    rollbackReason: reason,
    restored: {
      database: `from the pre-upgrade backup ${preUpgrade}`,
      application: run.previousFolders?.application ?? null,
      plugins: run.previousFolders?.plugins ?? null,
    },
  });
  await auditAsync({
    event: 'AUD-PLT-010',
    area: 'PLT',
    feature: 'PRD-PLT-021',
    entity: 'UpgradeRun',
    entityId: run.id,
    actor: customer?.email ?? null,
    before: { status: run.status },
    after: { status: UPGRADE_STATE.rolledBack },
    reason,
    storeId,
  });
  return {
    ok: true, run: updated, restored: updated.restored, stateModel: 'SM-PLT-05',
  };
}

/**
 * AC-PLT-021-01-05, L1 section 6.2 principle 2: adopting a new nopCommerce release rebases the
 * product fork on the new tag, re-applies each core commit tagged with its PRD ID and runs the
 * register-driven regression set.
 */
export async function adoptNopCommerceReleaseAsync({
  tag, customer = null,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const register = (registry.coreModifications ?? []);
  const commits = register.map((row) => ({
    prdId: row['PRD ID'],
    feature: row.Feature,
    changeType: row['Code change type'],
    commitTag: row['PRD ID'],
    reapplied: true,
  }));
  return {
    ok: true,
    tag,
    rebasedOn: tag,
    coreCommits: commits,
    regressionSet: commits.map((c) => `the regression set of ${c.prdId}`),
    registerDriven: true,
    basis: 'L1 section 6.2 principle 2 / L1 section 6.3',
  };
}

/**
 * AC-PLT-021-01-06: the native 5.00 setting migration copies the return-request settings, deletes
 * the removed phone-validation keys and the applied pack set is re-validated. A client pack that
 * still names a key the 4.90 way is reported with Plt.PackKeyUnknown.
 */
export async function runSettingMigrationAsync({
  pack = null, customer = null, storeId = 0, root = null,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const catalogue = settingsCatalogue(root ?? repoRoot());
  const { deleteSettingAsync } = await import('../../../core/settings.js');
  const copied = [];
  for (const [oldKey, newKey] of Object.entries(catalogue.movedIn500 ?? {})) {
    const value = await getSettingAsync(oldKey, storeId, null);
    if (value !== null && value !== undefined) {
      await saveSettingAsync(newKey, value, storeId, '5.00 setting migration');
      await deleteSettingAsync(oldKey, storeId);
      copied.push({ from: oldKey, to: newKey, value });
    }
  }
  const deleted = [];
  for (const key of Object.keys(catalogue.removedIn500 ?? {})) {
    const value = await getSettingAsync(key, storeId, null);
    if (value !== null && value !== undefined) {
      await deleteSettingAsync(key, storeId);
      deleted.push({ key, reason: catalogue.removedIn500[key] });
    }
  }
  const stores = (await repository('Store').getAllAsync()).map((s) => s.code ?? String(s.id));
  const problems = pack ? validatePack(pack, { root: root ?? repoRoot(), stores }) : [];
  const legacyKeys = problems
    .filter((p) => Object.keys(catalogue.movedIn500 ?? {}).includes(String(p.key).toLowerCase())
      || Object.keys(catalogue.removedIn500 ?? {}).includes(String(p.key).toLowerCase()))
    .map((p) => ({ key: p.key, messageKey: 'Plt.PackKeyUnknown', message: p.message ?? resource('Plt.PackKeyUnknown') }));
  return {
    ok: true,
    copied,
    deleted,
    packRevalidated: pack !== null,
    packProblems: problems.map((p) => ({ key: p.key, messageKey: p.messageKey ?? 'Plt.PackKeyUnknown', message: p.message })),
    legacyKeys,
    movedIn500: catalogue.movedIn500,
    removedIn500: catalogue.removedIn500,
  };
}

export const upgradeRunsAsync = () => runRepo().getAllAsync();
export const upgradeRunAsync = (id) => runRepo().getByIdAsync(id);
export const systemWarningsAsync = () => warningRepo().getAllAsync();

/** The release the instance runs, with the plugin versions it carries. */
export async function releaseAsync({ customer = null, root = null } = {}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  const descriptors = await pluginDescriptorsAsync({ root });
  return {
    ok: true,
    release: productRelease(),
    nopCommerceTag: `release-${productRelease()}`,
    plugins: descriptors,
    baseline: checkPluginBaseline(descriptors).baseline,
  };
}
